// ==UserScript==
// @name         NationStates Collection Manager
// @namespace    Orks
// @version      16.1
// @description  Collection dashboard with live 50-event trade analysis. No persistent local database.
// @author       Orks
// @match        https://www.nationstates.net/page=deck/value_deck=1*
// @grant        none
// ==/UserScript==

(() => {
    "use strict";

    const VERSION = "v16.1";
    const API_DELAY_MS = 1100;

    const colours = {
        opportunity: {
            bg: "rgba(0,255,120,0.25)",
            border: "#00ff66"
        },
        premium: {
            bg: "rgba(255,215,0,0.30)",
            border: "#ffd700"
        },
        duplicate: {
            bg: "rgba(0,180,255,0.25)",
            border: "#0099ff"
        },
        junk: {
            bg: "rgba(255,60,60,0.25)",
            border: "#ff3333"
        },
        floor: {
            bg: "rgba(150,150,150,0.20)",
            border: "#888"
        },
        hold: {
            bg: "rgba(180,180,180,0.15)",
            border: "#999"
        }
    };

    const state = {
        cards: [],
        results: new Map(),
        controller: null,
        running: false
    };

    // ---------------------------------------------------------
    // GENERAL HELPERS
    // ---------------------------------------------------------

    function money(value) {
        if (value === null || value === undefined) {
            return NaN;
        }

        const text = String(value).trim();

        if (!text || text === "—" || text === "-") {
            return NaN;
        }

        const match = text.replace(/,/g, "").match(/-?[\d.]+/);

        if (!match) {
            return NaN;
        }

        const result = Number(match[0]);

        return Number.isFinite(result) ? result : NaN;
    }

    function escapeHTML(value) {
        return String(value ?? "").replace(/[&<>"']/g, char => ({
            "&": "&amp;",
            "<": "&lt;",
            ">": "&gt;",
            '"': "&quot;",
            "'": "&#39;"
        })[char]);
    }

    function median(values) {
        if (!values.length) {
            return NaN;
        }

        const sorted = [...values].sort((a, b) => a - b);
        const middle = Math.floor(sorted.length / 2);

        if (sorted.length % 2) {
            return sorted[middle];
        }

        return (sorted[middle - 1] + sorted[middle]) / 2;
    }

    function formatNumber(value, decimals = 2) {
        return Number.isFinite(value)
            ? value.toFixed(decimals)
            : "N/A";
    }

    function formatPercent(value) {
        if (!Number.isFinite(value)) {
            return "N/A";
        }

        const prefix = value > 0 ? "+" : "";
        return `${prefix}${value.toFixed(2)}%`;
    }

    function getText(parent, selector) {
        return parent.querySelector(selector)?.textContent?.trim() || "";
    }

    function sleep(ms, signal) {
        return new Promise((resolve, reject) => {
            if (signal?.aborted) {
                reject(new DOMException("Aborted", "AbortError"));
                return;
            }

            const timer = setTimeout(() => {
                signal?.removeEventListener("abort", onAbort);
                resolve();
            }, ms);

            function onAbort() {
                clearTimeout(timer);
                reject(new DOMException("Aborted", "AbortError"));
            }

            signal?.addEventListener("abort", onAbort, { once: true });
        });
    }

    // ---------------------------------------------------------
    // TABLE DISCOVERY
    // ---------------------------------------------------------

    const table = [...document.querySelectorAll("table")].find(candidate => {
        const text = candidate.innerText.toLowerCase();

        return (
            text.includes("ask") &&
            text.includes("bid") &&
            text.includes("value") &&
            text.includes("copies")
        );
    });

    if (!table) {
        return;
    }

    // ---------------------------------------------------------
    // CARD IDENTIFICATION
    // ---------------------------------------------------------

    function getCardIdentity(row) {
        const links = [...row.querySelectorAll('a[href*="card="]')];

        for (const link of links) {
            const href = link.href;

            const cardMatch = href.match(/[?&/]card=(\d+)/);
            const seasonMatch = href.match(/[?&/]season=(\d+)/);

            if (cardMatch && seasonMatch) {
                return {
                    cardId: cardMatch[1],
                    season: seasonMatch[1],
                    name: link.textContent.trim() || "Unknown card"
                };
            }
        }

        return null;
    }

    function collectCards() {
        const cards = [];
        const seen = new Set();

        for (const row of table.querySelectorAll("tr")) {
            const cells = [...row.querySelectorAll("td")];

            if (cells.length < 6) {
                continue;
            }

            const identity = getCardIdentity(row);

            if (!identity) {
                continue;
            }

            const key = `${identity.cardId}-${identity.season}`;

            if (seen.has(key)) {
                continue;
            }

            seen.add(key);

            const ask = money(cells[2].innerText);
            const bid = money(cells[3].innerText);
            const mv = money(cells[4].innerText);
            const copies = money(cells[5].innerText) || 1;

            if (!Number.isFinite(mv)) {
                continue;
            }

            cards.push({
                ...identity,
                key,
                row,
                ask,
                bid,
                mv,
                copies
            });
        }

        return cards;
    }

    state.cards = collectCards();

    // ---------------------------------------------------------
    // EXISTING PORTFOLIO CLASSIFICATION
    // ---------------------------------------------------------

    const stats = {
        opportunity: 0,
        premium: 0,
        duplicate: 0,
        junk: 0,
        floor: 0,
        hold: 0,
        mv: 0,
        bids: 0,
        cards: 0,
        copies: 0
    };

    function decorate(row, type, label) {
        const colour = colours[type];

        row.style.backgroundColor = colour.bg;
        row.style.outline = `2px solid ${colour.border}`;

        const first = row.querySelector("td");

        if (first && !first.innerHTML.includes("★")) {
            const marker = document.createElement("div");
            marker.innerHTML = `<b>★ ${escapeHTML(label)}</b>`;
            first.prepend(marker);
        }
    }

    function classifyCards() {
        for (const card of state.cards) {
            const {
                row,
                mv,
                bid,
                copies
            } = card;

            stats.cards++;
            stats.copies += copies;
            stats.mv += mv * copies;

            if (Number.isFinite(bid)) {
                stats.bids += bid * copies;
            }

            // Genuine sell opportunity: bid exceeds MV.
            if (
                Number.isFinite(bid) &&
                bid > mv &&
                mv > 0
            ) {
                stats.opportunity++;

                decorate(
                    row,
                    "opportunity",
                    `SELL OPPORTUNITY ${bid.toFixed(2)} (${Math.round((bid / mv) * 100)}% MV)`
                );

                continue;
            }

            // Premium cards.
            if (mv >= 10) {
                stats.premium++;

                decorate(
                    row,
                    "premium",
                    `PREMIUM MV ${mv.toFixed(2)}`
                );

                continue;
            }

            // Duplicate investments.
            if (copies >= 5) {
                stats.duplicate++;

                decorate(
                    row,
                    "duplicate",
                    `DUPLICATE INVESTMENT x${copies}`
                );

                continue;
            }

            // Junk review: evaluated before market floor so this
            // classification is reachable.
            if (
                mv < 0.25 &&
                copies <= 2 &&
                !Number.isFinite(bid)
            ) {
                stats.junk++;

                decorate(
                    row,
                    "junk",
                    `JUNK REVIEW MV ${mv.toFixed(2)}`
                );

                continue;
            }

            // Low market value.
            if (mv <= 0.50) {
                stats.floor++;

                decorate(
                    row,
                    "floor",
                    `MARKET FLOOR MV ${mv.toFixed(2)}`
                );

                continue;
            }

            stats.hold++;

            decorate(
                row,
                "hold",
                `HOLD MV ${mv.toFixed(2)}`
            );
        }
    }

    classifyCards();

    // ---------------------------------------------------------
    // DASHBOARD
    // ---------------------------------------------------------

    const box = document.createElement("div");

    box.id = "orks-collection-manager";
    box.style.cssText = `
        padding:14px;
        margin:14px 0;
        background:#111;
        color:#eee;
        border:2px solid #444;
        border-radius:6px;
        font-family:Arial,sans-serif;
        font-size:13px;
        line-height:1.6;
    `;

    box.innerHTML = `
        <h2 style="margin:0 0 12px 0;color:#fff;">
            📊 NationStates Collection Manager ${VERSION}
        </h2>

        <div style="
            display:grid;
            grid-template-columns:repeat(auto-fit,minmax(145px,1fr));
            gap:8px;
            margin-bottom:12px;
        ">
            <div class="cm-stat">
                🟢 Sell opportunities:
                <b>${stats.opportunity}</b>
            </div>
            <div class="cm-stat">
                🟡 Premium cards:
                <b>${stats.premium}</b>
            </div>
            <div class="cm-stat">
                🔷 Duplicate investments:
                <b>${stats.duplicate}</b>
            </div>
            <div class="cm-stat">
                🔴 Junk review:
                <b>${stats.junk}</b>
            </div>
            <div class="cm-stat">
                ⚪ Market floor:
                <b>${stats.floor}</b>
            </div>
            <div class="cm-stat">
                📦 Hold:
                <b>${stats.hold}</b>
            </div>
        </div>

        <hr style="border-color:#444;">

        <div style="
            display:grid;
            grid-template-columns:repeat(auto-fit,minmax(160px,1fr));
            gap:8px;
        ">
            <div>📦 Unique cards: <b>${stats.cards}</b></div>
            <div>🃏 Total copies: <b>${stats.copies}</b></div>
            <div>💰 Page MV: <b>${stats.mv.toFixed(2)}</b> bank</div>
            <div>💵 Current bids: <b>${stats.bids.toFixed(2)}</b> bank</div>
        </div>

        <hr style="border-color:#444;">

        <h3 style="margin:8px 0;">📈 Trade History Analysis</h3>

        <p style="margin:4px 0 10px;color:#bbb;">
            Analyse the latest 50 trade events for each visible card.
            This uses the API default and does not request additional
            card pages or maintain a local database.
        </p>

        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px;">
            <button id="cm-analyse" type="button">
                Analyse / Refresh Collection
            </button>
            <button id="cm-stop" type="button" disabled>
                Stop
            </button>
        </div>

        <div id="cm-progress" style="color:#bbb;margin:6px 0;">
            Ready. Trade analysis has not been run.
        </div>

        <div style="
            height:7px;
            background:#333;
            border-radius:5px;
            overflow:hidden;
            margin:8px 0 12px;
        ">
            <div id="cm-progress-bar" style="
                width:0%;
                height:100%;
                background:#00b96b;
                transition:width 0.2s;
            "></div>
        </div>

        <div id="cm-results"></div>

        <hr style="border-color:#444;">

        <b>Classification rules</b>
        <ul style="margin:5px 0 0;padding-left:20px;color:#ccc;">
            <li>Sell opportunity: current bid exceeds Market Value.</li>
            <li>Premium: Market Value of 10 bank or higher.</li>
            <li>Duplicates: five or more copies are treated as investments.</li>
            <li>Junk review: very low MV, few copies and no bid.</li>
            <li>Market floor: MV of 0.50 bank or lower.</li>
            <li>Hold: cards not meeting the other classifications.</li>
        </ul>

        <p style="margin:10px 0 0;color:#888;font-size:11px;">
            Trade analysis is indicative, not a guarantee of future Market Value.
            Results are held in memory only and disappear when this page is refreshed.
        </p>
    `;

    for (const stat of box.querySelectorAll(".cm-stat")) {
        stat.style.cssText = `
            background:#202020;
            padding:8px;
            border:1px solid #383838;
            border-radius:4px;
        `;
    }

    const buttons = box.querySelectorAll("button");

    for (const button of buttons) {
        button.style.cssText = `
            background:#292929;
            color:#fff;
            border:1px solid #666;
            border-radius:4px;
            padding:8px 12px;
            cursor:pointer;
            font-weight:bold;
        `;
    }

    table.parentNode.insertBefore(box, table);

    // ---------------------------------------------------------
    // TRADE API
    // ---------------------------------------------------------

    async function fetchTradeHistory(card, signal) {
        const endpoint =
            `/cgi-bin/api.cgi?q=card+trades;cardid=${encodeURIComponent(card.cardId)};season=${encodeURIComponent(card.season)}`;

        const response = await fetch(endpoint, {
            method: "GET",
            credentials: "omit",
            signal
        });

        if (!response.ok) {
            throw new Error(`HTTP ${response.status}`);
        }

        const xmlText = await response.text();
        const xml = new DOMParser().parseFromString(
            xmlText,
            "application/xml"
        );

        if (xml.querySelector("parsererror")) {
            throw new Error("Could not parse API response.");
        }

        const apiError = getText(xml, "ERROR");

        if (apiError) {
            throw new Error(apiError);
        }

        const cardNode = xml.querySelector("CARD");

        if (!cardNode) {
            throw new Error("No CARD element returned by API.");
        }

        const trades = [...cardNode.getElementsByTagName("TRADE")].map(node => {
            const rawPrice = getText(node, "PRICE");
            const parsedPrice = rawPrice === ""
                ? null
                : money(rawPrice);

            return {
                buyer: getText(node, "BUYER"),
                seller: getText(node, "SELLER"),
                price: Number.isFinite(parsedPrice) ? parsedPrice : null,
                timestamp: Number(getText(node, "TIMESTAMP")) || null
            };
        });

        return {
            cardId: getText(cardNode, "CARDID") || card.cardId,
            season: getText(cardNode, "SEASON") || card.season,
            category: getText(cardNode, "CATEGORY"),
            marketValue: money(getText(cardNode, "MARKET_VALUE")),
            trades
        };
    }

    // ---------------------------------------------------------
    // TRADE ANALYSIS
    // ---------------------------------------------------------

    function countParticipants(trades, field) {
        const counts = new Map();

        for (const trade of trades) {
            const name = trade[field];

            if (!name) {
                continue;
            }

            counts.set(name, (counts.get(name) || 0) + 1);
        }

        return counts;
    }

    function concentration(counts) {
        const total = [...counts.values()]
            .reduce((sum, count) => sum + count, 0);

        if (!total) {
            return 0;
        }

        const largest = Math.max(...counts.values());

        return largest / total * 100;
    }

    function analyseTrades(card, apiData) {
        const trades = apiData.trades;

        // Blank prices are deliberately excluded from price statistics.
        const pricedTrades = trades.filter(trade =>
            trade.price !== null &&
            Number.isFinite(trade.price)
        );

        const unpricedCount = trades.length - pricedTrades.length;

        // API returns newest events first.
        const recentTrades = pricedTrades.slice(0, 10);
        const olderTrades = pricedTrades.slice(10, 20);

        const recentPrices = recentTrades.map(trade => trade.price);
        const olderPrices = olderTrades.map(trade => trade.price);

        const recentMedian = median(recentPrices);
        const olderMedian = median(olderPrices);

        let movement = NaN;
        let direction = "Insufficient data";

        if (
            recentPrices.length >= 4 &&
            olderPrices.length >= 4 &&
            olderMedian > 0
        ) {
            movement = (
                (recentMedian - olderMedian) /
                olderMedian
            ) * 100;

            if (movement >= 2) {
                direction = "Rising";
            } else if (movement <= -2) {
                direction = "Falling";
            } else {
                direction = "Stable";
            }
        }

        const buyerCounts = countParticipants(pricedTrades, "buyer");
        const sellerCounts = countParticipants(pricedTrades, "seller");

        const uniqueBuyers = buyerCounts.size;
        const uniqueSellers = sellerCounts.size;

        const buyerConcentration = concentration(buyerCounts);
        const sellerConcentration = concentration(sellerCounts);

        const largestConcentration = Math.max(
            buyerConcentration,
            sellerConcentration
        );

        let confidence = "Low";

        if (
            pricedTrades.length >= 30 &&
            uniqueBuyers >= 8 &&
            uniqueSellers >= 8 &&
            largestConcentration <= 40
        ) {
            confidence = "High";
        } else if (
            pricedTrades.length >= 15 &&
            uniqueBuyers >= 4 &&
            uniqueSellers >= 4 &&
            largestConcentration <= 65
        ) {
            confidence = "Moderate";
        }

        let activity = "Quiet";

        if (trades.length >= 30) {
            activity = "Very active";
        } else if (trades.length >= 15) {
            activity = "Active";
        } else if (trades.length >= 5) {
            activity = "Some activity";
        }

        return {
            card,
            apiMarketValue: apiData.marketValue,
            category: apiData.category,
            eventCount: trades.length,
            pricedCount: pricedTrades.length,
            unpricedCount,
            recentMedian,
            olderMedian,
            movement,
            direction,
            confidence,
            activity,
            uniqueBuyers,
            uniqueSellers,
            buyerConcentration,
            sellerConcentration,
            trades
        };
    }

    // ---------------------------------------------------------
    // RESULTS DISPLAY
    // ---------------------------------------------------------

    const resultsContainer = box.querySelector("#cm-results");
    const progressText = box.querySelector("#cm-progress");
    const progressBar = box.querySelector("#cm-progress-bar");
    const analyseButton = box.querySelector("#cm-analyse");
    const stopButton = box.querySelector("#cm-stop");

    function directionColour(direction) {
        if (direction === "Rising") {
            return "#00df83";
        }

        if (direction === "Falling") {
            return "#ff6666";
        }

        if (direction === "Stable") {
            return "#e5c75c";
        }

        return "#aaa";
    }

    function renderResults() {
        if (!state.results.size) {
            resultsContainer.innerHTML = `
                <p style="color:#888;">
                    No trade analysis results yet.
                </p>
            `;
            return;
        }

        const results = [...state.results.values()];

        const rows = results.map(result => {
            const card = result.card;

            return `
                <tr>
                    <td>${escapeHTML(card.name)}</td>
                    <td>${result.eventCount}</td>
                    <td>${result.pricedCount}</td>
                    <td>${formatNumber(result.apiMarketValue)}</td>
                    <td>${formatNumber(result.recentMedian)}</td>
                    <td>${formatNumber(result.olderMedian)}</td>
                    <td style="
                        color:${directionColour(result.direction)};
                        font-weight:bold;
                    ">
                        ${escapeHTML(result.direction)}
                        ${Number.isFinite(result.movement)
                            ? `<br>${formatPercent(result.movement)}`
                            : ""}
                    </td>
                    <td>${escapeHTML(result.confidence)}</td>
                    <td>
                        ${result.uniqueBuyers} / ${result.uniqueSellers}
                    </td>
                </tr>
            `;
        }).join("");

        resultsContainer.innerHTML = `
            <div style="overflow-x:auto;">
                <table style="
                    width:100%;
                    border-collapse:collapse;
                    min-width:850px;
                    font-size:12px;
                ">
                    <thead>
                        <tr style="background:#292929;">
                            <th>Card</th>
                            <th>Events</th>
                            <th>Priced</th>
                            <th>API MV</th>
                            <th>Recent median</th>
                            <th>Older median</th>
                            <th>Price trend</th>
                            <th>Confidence</th>
                            <th>Buyers / Sellers</th>
                        </tr>
                    </thead>
                    <tbody>${rows}</tbody>
                </table>
            </div>

            <p style="color:#aaa;margin:8px 0;">
                Buyer/seller figures show unique participants.
                Confidence also considers transaction concentration.
            </p>

            <div style="
                display:grid;
                grid-template-columns:repeat(auto-fit,minmax(230px,1fr));
                gap:8px;
                margin-top:12px;
            ">
                ${results.map(renderCardDetail).join("")}
            </div>
        `;

        for (const row of resultsContainer.querySelectorAll("tr")) {
            for (const cell of row.children) {
                cell.style.cssText += `
                    padding:7px;
                    border:1px solid #444;
                    text-align:left;
                `;
            }
        }
    }

    function renderCardDetail(result) {
        const card = result.card;

        const buyerRisk = result.buyerConcentration;
        const sellerRisk = result.sellerConcentration;

        return `
            <details style="
                background:#1d1d1d;
                border:1px solid #444;
                border-radius:4px;
                padding:9px;
            ">
                <summary style="cursor:pointer;font-weight:bold;">
                    ${escapeHTML(card.name)} — Trade detail
                </summary>

                <div style="margin-top:8px;color:#ccc;">
                    <div>
                        <b>Market Value:</b>
                        Page ${formatNumber(card.mv)} /
                        API ${formatNumber(result.apiMarketValue)}
                    </div>

                    <div>
                        <b>Events returned:</b>
                        ${result.eventCount}
                    </div>

                    <div>
                        <b>Priced events:</b>
                        ${result.pricedCount}
                    </div>

                    <div>
                        <b>Unpriced events:</b>
                        ${result.unpricedCount}
                    </div>

                    <div>
                        <b>Recent median:</b>
                        ${formatNumber(result.recentMedian)}
                    </div>

                    <div>
                        <b>Older median:</b>
                        ${formatNumber(result.olderMedian)}
                    </div>

                    <div>
                        <b>Buyer concentration:</b>
                        ${buyerRisk.toFixed(1)}%
                    </div>

                    <div>
                        <b>Seller concentration:</b>
                        ${sellerRisk.toFixed(1)}%
                    </div>

                    <div>
                        <b>Trading activity:</b>
                        ${escapeHTML(result.activity)}
                    </div>

                    <div>
                        <b>Confidence:</b>
                        ${escapeHTML(result.confidence)}
                    </div>
                </div>

                <details style="margin-top:9px;">
                    <summary style="cursor:pointer;">
                        View returned trade events
                    </summary>

                    <div style="overflow-x:auto;margin-top:6px;">
                        <table style="
                            width:100%;
                            border-collapse:collapse;
                            font-size:11px;
                            min-width:420px;
                        ">
                            <thead>
                                <tr>
                                    <th style="text-align:left;">Buyer</th>
                                    <th style="text-align:left;">Price</th>
                                    <th style="text-align:left;">Seller</th>
                                    <th style="text-align:left;">Date</th>
                                </tr>
                            </thead>
                            <tbody>
                                ${result.trades.map(trade => `
                                    <tr>
                                        <td>${escapeHTML(trade.buyer || "Unknown")}</td>
                                        <td>
                                            ${trade.price === null
                                                ? '<span style="color:#aaa;">Unpriced</span>'
                                                : formatNumber(trade.price)}
                                        </td>
                                        <td>${escapeHTML(trade.seller || "Unknown")}</td>
                                        <td>
                                            ${trade.timestamp
                                                ? new Date(trade.timestamp * 1000).toLocaleString()
                                                : "Unknown"}
                                        </td>
                                    </tr>
                                `).join("")}
                            </tbody>
                        </table>
                    </div>
                </details>
            </details>
        `;
    }

    // ---------------------------------------------------------
    // ANALYSIS QUEUE
    // ---------------------------------------------------------

    async function runAnalysis() {
        if (state.running) {
            return;
        }

        if (!state.cards.length) {
            progressText.textContent = "No cards were found to analyse.";
            return;
        }

        state.running = true;
        state.controller = new AbortController();

        const signal = state.controller.signal;

        analyseButton.disabled = true;
        stopButton.disabled = false;
        analyseButton.style.opacity = "0.5";

        state.results.clear();
        renderResults();

        let completed = 0;
        let failed = 0;

        const total = state.cards.length;

        progressText.textContent =
            `Starting analysis of ${total} cards...`;

        progressBar.style.width = "0%";

        try {
            for (let index = 0; index < total; index++) {
                if (signal.aborted) {
                    break;
                }

                const card = state.cards[index];

                progressText.textContent =
                    `Analysing ${index + 1} of ${total}: ${card.name}`;

                try {
                    const apiData = await fetchTradeHistory(card, signal);
                    const analysis = analyseTrades(card, apiData);

                    state.results.set(card.key, analysis);
                    completed++;

                    renderResults();

                } catch (error) {
                    if (error.name === "AbortError") {
                        throw error;
                    }

                    failed++;

                    state.results.set(card.key, {
                        card,
                        eventCount: 0,
                        pricedCount: 0,
                        unpricedCount: 0,
                        apiMarketValue: NaN,
                        recentMedian: NaN,
                        olderMedian: NaN,
                        movement: NaN,
                        direction: "API error",
                        confidence: "Unavailable",
                        activity: "Unavailable",
                        uniqueBuyers: 0,
                        uniqueSellers: 0,
                        buyerConcentration: 0,
                        sellerConcentration: 0,
                        trades: [],
                        error: error.message
                    });

                    renderResults();
                }

                const progress = ((index + 1) / total) * 100;
                progressBar.style.width = `${progress}%`;

                if (index < total - 1 && !signal.aborted) {
                    await sleep(API_DELAY_MS, signal);
                }
            }

            if (signal.aborted) {
                progressText.textContent =
                    `Stopped. ${completed} cards analysed; ${failed} failed.`;
            } else {
                progressText.textContent =
                    `Finished. ${completed} cards analysed; ${failed} failed.`;
            }

        } catch (error) {
            if (error.name === "AbortError") {
                progressText.textContent =
                    `Stopped. ${completed} cards analysed; ${failed} failed.`;
            } else {
                progressText.textContent =
                    `Analysis interrupted: ${error.message}`;
            }

        } finally {
            state.running = false;
            state.controller = null;

            analyseButton.disabled = false;
            stopButton.disabled = true;
            analyseButton.style.opacity = "1";
        }
    }

    // ---------------------------------------------------------
    // BUTTON EVENTS
    // ---------------------------------------------------------

    analyseButton.addEventListener("click", runAnalysis);

    stopButton.addEventListener("click", () => {
        if (state.controller) {
            state.controller.abort();
            progressText.textContent = "Stopping analysis...";
        }
    });

    // ---------------------------------------------------------
    // INITIAL DISPLAY
    // ---------------------------------------------------------

    resultsContainer.innerHTML = `
        <p style="color:#888;">
            Select <b>Analyse / Refresh Collection</b> to retrieve
            the latest 50 trade events for each visible card.
        </p>
    `;

})();
