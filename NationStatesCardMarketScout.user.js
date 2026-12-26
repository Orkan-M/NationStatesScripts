// ==UserScript==
// @name         NationStates Card Market Scout
// @namespace    Orks
// @version      6.3
// @description  Automatically analyses coloured NationStates market opportunities using transaction history and rarity-relative market valuations.
// @author       Orks
// @match        https://*.nationstates.net/*show_market=cards*
// @match        https://*.nationstates.net/*show_market=auctions*
// @grant        none
// ==/UserScript==

(() => {
    'use strict';

    const CONFIG = {
        apiDelayMs: 1100,
        maximumWindow: 15,
        minimumPricedTrades: 10,

        // Rarity-relative market valuation.
        marketValue: {
            minimumSample: 10,

            // Absolute minimum MV thresholds.
            premiumMinimum: 1.00,
            highMinimum: 0.50,
            standardMinimum: 0.10,

            // Relative percentile thresholds.
            premiumPercentile: 0.90,
            highPercentile: 0.75,
            standardPercentile: 0.25
        },

        // Historical opportunity score.
        weights: {
            opportunity: {
                discount: 35,
                liquidity: 25,
                momentum: 20,
                bidSupport: 15,
                marketValue: 5
            },
            flip: {
                discount: 40,
                liquidity: 20,
                momentum: 10,
                bidSupport: 25,
                marketValue: 5
            },
            hold: {
                discount: 20,
                liquidity: 30,
                momentum: 35,
                bidSupport: 10,
                marketValue: 5
            }
        },

        thresholds: {
            premium: 85,
            strong: 70,
            speculative: 55,
            watch: 40
        },

        history: {
            strongLiquidityTrades: 30,
            moderateLiquidityTrades: 15,
            weakLiquidityTrades: 10,

            strongConcentration: 0.40,
            moderateConcentration: 0.65,

            fallingMomentum: -10,
            severeFallingMomentum: -20
        },

        legacy: {
            discountForFullScore: 0.70,

            flip: {
                premiumScore: 80,
                opportunityScore: 65,
                premiumDiscount: 0.50,
                premiumBidSupport: 0.75,
                opportunityDiscount: 0.30,
                opportunityBidSupport: 0.40,
                speculativeDiscount: 0.50,
                speculativeMaxBidSupport: 0.40
            },

            hold: {
                strongScore: 75,
                strongDiscount: 0.60,
                strongBidSupport: 0.25,
                opportunityDiscount: 0.40,
                opportunityBidSupport: 0.10,
                speculativeDiscount: 0.50,
                speculativeMaxBidSupport: 0.10
            },

            overpriced: {
                askToMv: 1.50,
                maxBidToAsk: 0.50
            }
        }
    };

    const JUNK_VALUES = {
        COMMON: 0.01,
        UNCOMMON: 0.05,
        RARE: 0.10,
        'ULTRA-RARE': 0.20,
        EPIC: 0.50,
        LEGENDARY: 1.00
    };

    const COLORS = {
        premium: {
            background: 'rgba(255, 215, 0, 0.30)',
            border: '#d6a900'
        },
        good: {
            background: 'rgba(0, 200, 90, 0.22)',
            border: '#00a94f'
        },
        speculative: {
            background: 'rgba(255, 165, 0, 0.20)',
            border: '#e69500'
        },
        junk: {
            background: 'rgba(0, 170, 255, 0.22)',
            border: '#0099ff'
        },
        avoid: {
            background: 'rgba(255, 70, 70, 0.22)',
            border: '#e04444'
        },
        neutral: {
            background: 'rgba(150, 150, 150, 0.10)',
            border: '#888888'
        }
    };

    const RARITY_PATTERN =
        /\b(ULTRA[\s-]*RARE|LEGENDARY|UNCOMMON|COMMON|EPIC|RARE)\b/i;

    let analysisController = null;
    let analysisRunning = false;

    // ============================================================
    // GENERAL HELPERS
    // ============================================================

    function parseMoney(value) {
        if (value == null) return null;

        const text = String(value).trim();

        if (!text || /^(?:—|–|-|n\/?a)$/i.test(text)) {
            return null;
        }

        const match = text
            .replace(/,/g, '')
            .match(/-?\d+(?:\.\d+)?/);

        if (!match) return null;

        const number = Number(match[0]);

        return Number.isFinite(number) ? number : null;
    }

    function normaliseHeader(value) {
        return String(value || '')
            .toLowerCase()
            .replace(/[^a-z]/g, '');
    }

    function directCells(row) {
        return Array.from(row.children).filter(element =>
            element.tagName === 'TD' || element.tagName === 'TH'
        );
    }

    function clamp(value, min = 0, max = 1) {
        return Math.min(max, Math.max(min, value));
    }

    function formatMoney(value) {
        return Number(value).toFixed(2);
    }

    function roundScore(value) {
        return Math.round(clamp(value, 0, 100));
    }

    function median(values) {
        if (!values.length) return null;

        const sorted = [...values].sort((a, b) => a - b);
        const middle = Math.floor(sorted.length / 2);

        if (sorted.length % 2) {
            return sorted[middle];
        }

        return (sorted[middle - 1] + sorted[middle]) / 2;
    }

    function findColumnMap(table) {
        const rows = Array.from(table.querySelectorAll('tr'));

        for (const row of rows) {
            const cells = directCells(row);

            if (!cells.length) continue;

            const headers = cells.map(cell =>
                normaliseHeader(cell.innerText || cell.textContent)
            );

            const ask = headers.findIndex(value =>
                value === 'ask' || value === 'askingprice'
            );

            const bid = headers.findIndex(value =>
                value === 'bid' || value === 'highestbid'
            );

            const value = headers.findIndex(header =>
                header === 'value' ||
                header === 'marketvalue' ||
                header === 'mv'
            );

            if (ask !== -1 && bid !== -1 && value !== -1) {
                return {
                    headerRow: row,
                    ask,
                    bid,
                    value,
                    rows
                };
            }
        }

        return null;
    }

    function getRarity(row) {
        const match = String(row.innerText || '')
            .match(RARITY_PATTERN);

        if (!match) return null;

        return match[1]
            .toUpperCase()
            .replace(/[\s]+/g, '-');
    }

    // ============================================================
    // RARITY-RELATIVE MARKET VALUE
    // ============================================================

    function percentile(values, p) {
        if (!values.length) return null;

        const sorted = [...values].sort((a, b) => a - b);

        if (sorted.length === 1) return sorted[0];

        const index = (sorted.length - 1) * p;
        const lower = Math.floor(index);
        const upper = Math.ceil(index);
        const fraction = index - lower;

        return sorted[lower] +
            (sorted[upper] - sorted[lower]) * fraction;
    }

    function buildRarityMarketValueDistributions(tables) {
        const distributions = new Map();

        for (const table of tables) {
            const columnMap = findColumnMap(table);

            if (!columnMap) continue;

            for (const row of columnMap.rows) {
                if (row === columnMap.headerRow) continue;

                const cells = directCells(row);
                const rarity = getRarity(row);

                if (!rarity || !(rarity in JUNK_VALUES)) {
                    continue;
                }

                const mv = parseMoney(
                    cells[columnMap.value]?.innerText
                );

                if (mv == null || mv <= 0) continue;

                if (!distributions.has(rarity)) {
                    distributions.set(rarity, []);
                }

                distributions.get(rarity).push(mv);
            }
        }

        const result = new Map();

        for (const [rarity, values] of distributions) {
            if (values.length < CONFIG.marketValue.minimumSample) {
                result.set(rarity, {
                    count: values.length,
                    sufficient: false
                });

                continue;
            }

            result.set(rarity, {
                count: values.length,
                sufficient: true,
                premium: percentile(
                    values,
                    CONFIG.marketValue.premiumPercentile
                ),
                high: percentile(
                    values,
                    CONFIG.marketValue.highPercentile
                ),
                standard: percentile(
                    values,
                    CONFIG.marketValue.standardPercentile
                )
            });
        }

        return result;
    }

    function classifyRarityMarketValue(rarity, mv, distributions) {
        const distribution = distributions.get(rarity);

        if (
            !distribution ||
            !distribution.sufficient ||
            mv == null
        ) {
            return null;
        }

        const config = CONFIG.marketValue;

        // A card must meet BOTH the absolute MV threshold
        // and the rarity-relative percentile threshold.
        if (
            mv >= config.premiumMinimum &&
            mv >= distribution.premium
        ) {
            return {
                label: 'PREMIUM MV',
                tier: 'premium',
                sampleSize: distribution.count,
                percentileValues: distribution
            };
        }

        if (
            mv >= config.highMinimum &&
            mv >= distribution.high
        ) {
            return {
                label: 'HIGH MV',
                tier: 'high',
                sampleSize: distribution.count,
                percentileValues: distribution
            };
        }

        if (
            mv >= config.standardMinimum &&
            mv >= distribution.standard
        ) {
            return {
                label: 'STANDARD MV',
                tier: 'standard',
                sampleSize: distribution.count,
                percentileValues: distribution
            };
        }

        return {
            label: 'LOW MV',
            tier: 'low',
            sampleSize: distribution.count,
            percentileValues: distribution
        };
    }

    // ============================================================
    // CARD IDENTITY
    // ============================================================

    function getCardIdentity(row) {
        for (const link of row.querySelectorAll('a[href]')) {
            const href = link.href || '';

            const cardMatch = href.match(
                /(?:[?&/])card=(\d+)/i
            );

            const seasonMatch = href.match(
                /(?:[?&/])season=(\d+)/i
            );

            if (cardMatch && seasonMatch) {
                return {
                    cardId: cardMatch[1],
                    season: seasonMatch[1]
                };
            }
        }

        return null;
    }

    function registerCandidate(row, ask, bid, mv) {
        if (ask == null || ask <= 0) return;

        const identity = getCardIdentity(row);

        if (!identity) return;

        row.dataset.marketScoutCandidate = '1';
        row.dataset.marketScoutCardId = identity.cardId;
        row.dataset.marketScoutSeason = identity.season;
        row.dataset.marketScoutAsk = String(ask);
        row.dataset.marketScoutMv =
            mv == null ? '' : String(mv);
        row.dataset.marketScoutBid =
            bid == null ? '' : String(bid);
    }

    // ============================================================
    // LEGACY v6.0 SCORING
    // Preserved for comparison.
    // ============================================================

    function scoreLegacyCard(ask, bid, mv) {
        const discount = clamp(1 - ask / mv);

        const bidSupport =
            bid != null && ask > 0
                ? clamp(bid / ask)
                : 0;

        const discountScore =
            clamp(
                discount /
                CONFIG.legacy.discountForFullScore
            ) * 100;

        const flipScore = Math.round(
            discountScore * 0.55 +
            bidSupport * 100 * 0.45
        );

        const holdScore = Math.round(
            discountScore * 0.80 +
            bidSupport * 100 * 0.20
        );

        return {
            discount,
            bidSupport,
            flipScore,
            holdScore
        };
    }

    function classifyLegacyFlip(metrics) {
        const c = CONFIG.legacy.flip;

        const {
            discount,
            bidSupport,
            flipScore
        } = metrics;

        if (
            flipScore >= c.premiumScore &&
            discount >= c.premiumDiscount &&
            bidSupport >= c.premiumBidSupport
        ) {
            return {
                label: 'PREMIUM FLIP',
                tone: 'premium'
            };
        }

        if (
            flipScore >= c.opportunityScore &&
            discount >= c.opportunityDiscount &&
            bidSupport >= c.opportunityBidSupport
        ) {
            return {
                label: 'FLIP OPPORTUNITY',
                tone: 'good'
            };
        }

        if (
            discount >= c.speculativeDiscount &&
            bidSupport < c.speculativeMaxBidSupport
        ) {
            return {
                label: 'SPECULATIVE FLIP',
                tone: 'speculative'
            };
        }

        return null;
    }

    function classifyLegacyHold(metrics) {
        const c = CONFIG.legacy.hold;

        const {
            discount,
            bidSupport,
            holdScore
        } = metrics;

        if (
            holdScore >= c.strongScore &&
            discount >= c.strongDiscount &&
            bidSupport >= c.strongBidSupport
        ) {
            return {
                label: 'STRONG HOLD CANDIDATE',
                tone: 'good'
            };
        }

        if (
            discount >= c.opportunityDiscount &&
            bidSupport >= c.opportunityBidSupport
        ) {
            return {
                label: 'HOLD OPPORTUNITY',
                tone: 'good'
            };
        }

        if (
            discount >= c.speculativeDiscount &&
            bidSupport < c.speculativeMaxBidSupport
        ) {
            return {
                label: 'SPECULATIVE HOLD',
                tone: 'speculative'
            };
        }

        return null;
    }

    // ============================================================
    // ROW ANNOTATION
    // ============================================================

    function addAnnotation(row, labels, tooltip, tone) {
        row.style.opacity = '1';
        row.style.filter = 'none';

        const colour = COLORS[tone] || COLORS.neutral;

        row.style.backgroundColor = colour.background;
        row.style.outline = `2px solid ${colour.border}`;
        row.style.outlineOffset = '-2px';

        const firstCell = row.querySelector(
            ':scope > td:first-child, :scope > th:first-child'
        );

        if (!firstCell) return false;

        let panel = firstCell.querySelector(
            '.ns-market-scout-labels'
        );

        if (!panel) {
            panel = document.createElement('div');
            panel.className = 'ns-market-scout-labels';

            panel.style.cssText =
                'font-weight:700;font-size:11px;line-height:1.45;margin:0 0 4px 0;white-space:normal;';

            firstCell.prepend(panel);
        }

        panel.replaceChildren();

        labels.forEach(label => {
            const line = document.createElement('div');
            line.textContent = `★ ${label}`;
            panel.appendChild(line);
        });

        row.title = tooltip;
        return true;
    }

    function fade(row) {
        row.dataset.marketScoutFaded = '1';
        row.dataset.marketScoutCandidate = '0';

        delete row.dataset.marketScoutCardId;
        delete row.dataset.marketScoutSeason;
        delete row.dataset.marketScoutPriority;

        row.style.opacity = '0.30';
        row.style.filter = 'grayscale(75%)';

        if (row.dataset.marketScoutFadeBound === '1') {
            return;
        }

        row.dataset.marketScoutFadeBound = '1';

        row.addEventListener('mouseenter', () => {
            row.style.opacity = '1';
            row.style.filter = 'none';
        });

        row.addEventListener('mouseleave', () => {
            row.style.opacity = '0.30';
            row.style.filter = 'grayscale(75%)';
        });
    }

    // ============================================================
    // LEGACY MARKET SCAN
    // ============================================================

    function processTable(table, rarityMarketValues) {
        const columnMap = findColumnMap(table);

        if (!columnMap) {
            console.warn(
                '[Market Scout] Could not identify Ask, Bid and Value columns. Table left unchanged.'
            );
            return;
        }

        console.info('[Market Scout] Detected columns:', {
            ask: columnMap.ask,
            bid: columnMap.bid,
            value: columnMap.value
        });

        for (const row of columnMap.rows) {
            if (row === columnMap.headerRow) continue;

            if (row.dataset.marketScoutProcessed === '1') {
                continue;
            }

            const cells = directCells(row);

            if (
                cells.length <=
                Math.max(
                    columnMap.ask,
                    columnMap.bid,
                    columnMap.value
                )
            ) {
                continue;
            }

            const ask = parseMoney(
                cells[columnMap.ask]?.innerText
            );

            const bid = parseMoney(
                cells[columnMap.bid]?.innerText
            );

            const mv = parseMoney(
                cells[columnMap.value]?.innerText
            );

            const rarity = getRarity(row);

            if (!rarity || !(rarity in JUNK_VALUES)) {
                fade(row);
                row.dataset.marketScoutProcessed = '1';
                continue;
            }

            if (
                ask == null ||
                ask <= 0 ||
                mv == null ||
                mv <= 0
            ) {
                fade(row);
                row.dataset.marketScoutProcessed = '1';
                continue;
            }

            const metrics = scoreLegacyCard(ask, bid, mv);
            const labels = [];

            const marketValueClassification =
                classifyRarityMarketValue(
                    rarity,
                    mv,
                    rarityMarketValues
                );

            let strongestTone = 'neutral';
            let priority = 0;

            const junkValue = JUNK_VALUES[rarity];
            const isJunkFloorBuy = ask <= junkValue;

            if (isJunkFloorBuy) {
                labels.push(
                    `JUNK FLOOR BUY ${junkValue.toFixed(2)}`
                );

                strongestTone = 'junk';
                priority = 1;
            }

            const flip = classifyLegacyFlip(metrics);

            if (flip) {
                labels.push(
                    `${flip.label} ${metrics.flipScore}/100`
                );

                const flipPriority =
                    flip.tone === 'premium' ? 5 :
                    flip.tone === 'good' ? 4 : 2;

                if (flipPriority > priority) {
                    priority = flipPriority;
                    strongestTone = flip.tone;
                }
            }

            const hold = classifyLegacyHold(metrics);

            if (hold) {
                labels.push(
                    `${hold.label} ${metrics.holdScore}/100`
                );

                const holdPriority =
                    hold.label === 'STRONG HOLD CANDIDATE' ? 4 :
                    hold.tone === 'good' ? 3 : 2;

                if (holdPriority > priority) {
                    priority = holdPriority;
                    strongestTone = hold.tone;
                }
            }

            const bidToAsk = metrics.bidSupport;

            const overpriced =
                ask >= mv * CONFIG.legacy.overpriced.askToMv &&
                (
                    bid == null ||
                    bidToAsk < CONFIG.legacy.overpriced.maxBidToAsk
                );

            if (overpriced) {
                labels.push(
                    `OVERPRICED · MV ${mv.toFixed(2)}`
                );

                if (priority < 3) {
                    strongestTone = 'avoid';
                    priority = 3;
                }
            }

            const deeplyDiscountedWithoutDemand =
                metrics.discount >= 0.40 &&
                bidToAsk < 0.10;

            if (
                deeplyDiscountedWithoutDemand &&
                !overpriced
            ) {
                labels.push('MV UNCONFIRMED');
            }

            // Add rarity-relative MV classification only to
            // rows that already qualify for a legacy annotation.
            if (labels.length && marketValueClassification) {
                labels.push(
                    marketValueClassification.label
                );
            }

            if (!labels.length) {
                fade(row);
            } else {
                const bidText =
                    bid == null
                        ? 'No current bid'
                        : bid.toFixed(2);

                const tooltip = [
                    `Ask: ${ask.toFixed(2)}`,
                    `Bid: ${bidText}`,
                    `Market Value: ${mv.toFixed(2)}`,
                    marketValueClassification
                        ? `Rarity-relative valuation: ${marketValueClassification.label}`
                        : 'Rarity-relative valuation: INSUFFICIENT DATA',
                    marketValueClassification
                        ? `Rarity sample: ${marketValueClassification.sampleSize} cards`
                        : '',
                    `Discount to MV: ${(metrics.discount * 100).toFixed(1)}%`,
                    `Bid support (bid ÷ ask): ${(metrics.bidSupport * 100).toFixed(1)}%`,
                    `Legacy Flip score: ${metrics.flipScore}/100`,
                    `Legacy Hold score: ${metrics.holdScore}/100`,
                    'Legacy scores are heuristic indicators.'
                ].filter(Boolean).join('\n');

                const annotated = addAnnotation(
                    row,
                    labels,
                    tooltip,
                    strongestTone
                );

                // Junk-floor buys remain visibly labelled but are
                // excluded from historical API analysis.
                // All other visibly coloured rows remain eligible.
                if (annotated) {
                    row.dataset.marketScoutFaded = '0';

                    if (isJunkFloorBuy) {
                        row.dataset.marketScoutCandidate = '0';

                        delete row.dataset.marketScoutCardId;
                        delete row.dataset.marketScoutSeason;
                        delete row.dataset.marketScoutPriority;
                    } else {
                        registerCandidate(row, ask, bid, mv);

                        row.dataset.marketScoutCandidate = '1';
                        row.dataset.marketScoutPriority = String(priority);
                    }
                } else {
                    fade(row);
                }
            }

            row.dataset.marketScoutProcessed = '1';
        }

        console.info('[Market Scout] Legacy scan complete.');
    }

    // ============================================================
    // API TRADE HISTORY
    // ============================================================

    function getTagText(parent, tagName) {
        const element =
            parent.getElementsByTagName(tagName)[0];

        return element
            ? String(element.textContent || '').trim()
            : '';
    }

    function parseTradeHistory(xmlText) {
        const parser = new DOMParser();

        const xml = parser.parseFromString(
            xmlText,
            'application/xml'
        );

        if (xml.querySelector('parsererror')) {
            throw new Error('Invalid XML returned by API.');
        }

        const card = xml.querySelector('CARD');

        if (!card) {
            throw new Error('API response did not contain CARD.');
        }

        const apiMarketValue = parseMoney(
            getTagText(card, 'MARKET_VALUE')
        );

        const tradeElements = Array.from(
            card.getElementsByTagName('TRADE')
        );

        const events = tradeElements.map(trade => {
            const rawPrice = getTagText(trade, 'PRICE');

            return {
                buyer: getTagText(trade, 'BUYER'),
                seller: getTagText(trade, 'SELLER'),
                price: parseMoney(rawPrice),
                timestamp:
                    Number(getTagText(trade, 'TIMESTAMP')) || null
            };
        });

        const pricedTrades = events.filter(trade =>
            trade.price != null && trade.price > 0
        );

        // API results are expected to be newest first.
        // Sort by timestamp when available to avoid relying on that.
        if (
            pricedTrades.length > 1 &&
            pricedTrades.every(trade => trade.timestamp != null)
        ) {
            pricedTrades.sort(
                (a, b) => b.timestamp - a.timestamp
            );
        }

        return {
            apiMarketValue,
            eventCount: events.length,
            unpricedCount: events.length - pricedTrades.length,
            pricedTrades
        };
    }

    async function fetchTradeHistory(card, signal) {
        const endpoint =
            `/cgi-bin/api.cgi?q=card+trades;cardid=${encodeURIComponent(card.cardId)};season=${encodeURIComponent(card.season)}`;

        const response = await fetch(endpoint, {
            method: 'GET',
            credentials: 'omit',
            signal
        });

        if (!response.ok) {
            throw new Error(`HTTP ${response.status}`);
        }

        return parseTradeHistory(
            await response.text()
        );
    }

    // ============================================================
    // HISTORICAL SCORING COMPONENTS
    // ============================================================

    function discountScore(discount) {
        if (discount >= 0.30) return 100;
        if (discount >= 0.20) return 90;
        if (discount >= 0.10) return 75;
        if (discount >= 0.05) return 60;
        if (discount >= 0) return 50;
        if (discount >= -0.10) return 25;
        return 0;
    }

    function momentumScore(momentumPct) {
        if (momentumPct == null) return 0;

        if (momentumPct >= 20) return 100;
        if (momentumPct >= 10) return 85;
        if (momentumPct >= 5) return 70;
        if (momentumPct > -5) return 50;
        if (momentumPct > -10) return 30;
        if (momentumPct > -20) return 15;

        return 0;
    }

    function participantScore(count) {
        if (count >= 8) return 100;
        if (count >= 5) return 75;
        if (count >= 3) return 50;
        if (count >= 2) return 25;
        return 0;
    }

    function concentrationScore(concentration) {
        if (concentration <= 0.40) return 100;
        if (concentration <= 0.65) return 70;
        if (concentration <= 0.80) return 40;
        return 10;
    }

    function volumeScore(count) {
        if (count >= 30) return 100;
        if (count >= 20) return 85;
        if (count >= 15) return 70;
        if (count >= 10) return 50;
        return 0;
    }

    function bidSupportScore(bid, ask) {
        if (bid == null || ask <= 0) return 0;

        // A bid equal to or above the ask receives full marks.
        return clamp(bid / ask) * 100;
    }

    function weightedScore(components, weights) {
        let total = 0;

        for (const key of Object.keys(weights)) {
            total += components[key] * weights[key];
        }

        return total / 100;
    }

    function getLargestParticipantShare(names) {
        const counts = new Map();

        names.forEach(name => {
            if (!name) return;

            counts.set(
                name,
                (counts.get(name) || 0) + 1
            );
        });

        const knownCount = names.filter(Boolean).length;

        if (!knownCount) return 1;

        return Math.max(...counts.values()) / knownCount;
    }

    function getLiquidity(trades, buyers, sellers, concentration) {
        const count = trades.length;
        const c = CONFIG.history;

        if (
            count >= c.strongLiquidityTrades &&
            buyers >= 8 &&
            sellers >= 8 &&
            concentration <= c.strongConcentration
        ) {
            return 'STRONG';
        }

        if (
            count >= c.moderateLiquidityTrades &&
            buyers >= 5 &&
            sellers >= 5 &&
            concentration <= c.moderateConcentration
        ) {
            return 'MODERATE';
        }

        if (
            count >= c.weakLiquidityTrades &&
            buyers >= 3 &&
            sellers >= 3
        ) {
            return 'WEAK';
        }

        return 'VERY WEAK';
    }

    function getFreshness(latestTimestamp) {
        if (!latestTimestamp) {
            return {
                label: 'UNKNOWN',
                ageDays: null,
                cap: 69
            };
        }

        const ageDays = Math.max(
            0,
            (Date.now() / 1000 - latestTimestamp) / 86400
        );

        if (ageDays <= 30) {
            return {
                label: 'FRESH',
                ageDays,
                cap: 100
            };
        }

        if (ageDays <= 90) {
            return {
                label: 'AGING',
                ageDays,
                cap: 84
            };
        }

        if (ageDays <= 180) {
            return {
                label: 'STALE',
                ageDays,
                cap: 69
            };
        }

        return {
            label: 'VERY STALE',
            ageDays,
            cap: 54
        };
    }

    // ============================================================
    // HISTORICAL ANALYSIS
    // ============================================================

    function analyseHistory(history, card) {
        const trades = history.pricedTrades;
        const count = trades.length;

        const buyers = new Set(
            trades.map(trade => trade.buyer).filter(Boolean)
        );

        const sellers = new Set(
            trades.map(trade => trade.seller).filter(Boolean)
        );

        const buyerConcentration =
            getLargestParticipantShare(
                trades.map(trade => trade.buyer)
            );

        const sellerConcentration =
            getLargestParticipantShare(
                trades.map(trade => trade.seller)
            );

        const concentration = Math.max(
            buyerConcentration,
            sellerConcentration
        );

        const liquidity = getLiquidity(
            trades,
            buyers.size,
            sellers.size,
            concentration
        );

        let recentMedian = null;
        let previousMedian = null;
        let momentumPct = null;
        let momentumDelta = null;
        let momentum = 'INSUFFICIENT DATA';
        let windowSize = 0;

        if (count >= CONFIG.minimumPricedTrades) {
            windowSize = Math.min(
                CONFIG.maximumWindow,
                Math.floor(count / 2)
            );

            const recent = trades
                .slice(0, windowSize)
                .map(trade => trade.price);

            const previous = trades
                .slice(windowSize, windowSize * 2)
                .map(trade => trade.price);

            recentMedian = median(recent);
            previousMedian = median(previous);

            if (
                recentMedian != null &&
                previousMedian != null &&
                previousMedian > 0
            ) {
                momentumDelta =
                    recentMedian - previousMedian;

                momentumPct =
                    (momentumDelta / previousMedian) * 100;

                if (momentumPct >= 5) {
                    momentum = 'RISING';
                } else if (momentumPct <= -5) {
                    momentum = 'FALLING';
                } else {
                    momentum = 'STABLE';
                }
            }
        }

        const latestTimestamp = trades.reduce(
            (latest, trade) =>
                trade.timestamp == null
                    ? latest
                    : Math.max(latest, trade.timestamp),
            0
        );

        const freshness = getFreshness(latestTimestamp);

        const askDiscount =
            recentMedian != null && recentMedian > 0
                ? (recentMedian - card.ask) / recentMedian
                : null;

        const mvDiscount =
            card.mv != null && card.mv > 0
                ? (card.mv - card.ask) / card.mv
                : null;

        const components = {
            discount:
                askDiscount == null
                    ? 0
                    : discountScore(askDiscount),

            liquidity:
                (
                    volumeScore(count) * 0.40 +
                    participantScore(buyers.size) * 0.20 +
                    participantScore(sellers.size) * 0.20 +
                    concentrationScore(concentration) * 0.20
                ),

            momentum: momentumScore(momentumPct),

            bidSupport: bidSupportScore(
                card.bid,
                card.ask
            ),

            marketValue:
                mvDiscount == null
                    ? 0
                    : discountScore(mvDiscount)
        };

        const scores = {
            opportunity: weightedScore(
                components,
                CONFIG.weights.opportunity
            ),

            flip: weightedScore(
                components,
                CONFIG.weights.flip
            ),

            hold: weightedScore(
                components,
                CONFIG.weights.hold
            )
        };

        let cap = 100;
        const restrictions = [];

        if (count < CONFIG.minimumPricedTrades) {
            return {
                insufficient: true,
                pricedCount: count,
                eventCount: history.eventCount,
                unpricedCount: history.unpricedCount,
                apiMarketValue: history.apiMarketValue,
                recentMedian,
                previousMedian,
                momentum,
                buyers: buyers.size,
                sellers: sellers.size,
                liquidity,
                freshness,
                components,
                scores: null,
                restrictions: [
                    `Fewer than ${CONFIG.minimumPricedTrades} priced transactions`
                ]
            };
        }

        if (liquidity === 'VERY WEAK') {
            cap = Math.min(cap, 54);
            restrictions.push('Very weak liquidity: maximum score 54');
        } else if (liquidity === 'WEAK') {
            cap = Math.min(cap, 69);
            restrictions.push('Weak liquidity: maximum score 69');
        }

        if (freshness.cap < 100) {
            cap = Math.min(cap, freshness.cap);
            restrictions.push(
                `${freshness.label} transaction history: maximum score ${freshness.cap}`
            );
        }

        if (
            momentumPct != null &&
            momentumPct <= CONFIG.history.severeFallingMomentum
        ) {
            cap = Math.min(cap, 69);
            restrictions.push(
                'Severely falling momentum: maximum score 69'
            );
        } else if (
            momentumPct != null &&
            momentumPct <= CONFIG.history.fallingMomentum
        ) {
            cap = Math.min(cap, 84);
            restrictions.push(
                'Falling momentum: maximum score 84'
            );
        }

        scores.opportunity = roundScore(
            Math.min(scores.opportunity, cap)
        );

        scores.flip = roundScore(
            Math.min(scores.flip, cap)
        );

        scores.hold = roundScore(
            Math.min(scores.hold, cap)
        );

        return {
            insufficient: false,
            pricedCount: count,
            eventCount: history.eventCount,
            unpricedCount: history.unpricedCount,
            apiMarketValue: history.apiMarketValue,
            recentMedian,
            previousMedian,
            momentum,
            momentumPct,
            momentumDelta,
            windowSize,
            askDiscount,
            mvDiscount,
            buyers: buyers.size,
            sellers: sellers.size,
            concentration,
            liquidity,
            freshness,
            components,
            scores,
            restrictions
        };
    }

    // ============================================================
    // HISTORICAL CLASSIFICATIONS
    // ============================================================

    function classifyHistorical(score) {
        const t = CONFIG.thresholds;

        if (score >= t.premium) {
            return {
                label: 'PREMIUM OPPORTUNITY',
                tone: 'premium'
            };
        }

        if (score >= t.strong) {
            return {
                label: 'STRONG OPPORTUNITY',
                tone: 'good'
            };
        }

        if (score >= t.speculative) {
            return {
                label: 'SPECULATIVE OPPORTUNITY',
                tone: 'speculative'
            };
        }

        if (score >= t.watch) {
            return {
                label: 'WATCHLIST',
                tone: 'neutral'
            };
        }

        return {
            label: 'AVOID',
            tone: 'avoid'
        };
    }

    // ============================================================
    // HISTORY DISPLAY
    // ============================================================

    function addHistoryAnnotation(row, result, history) {
        const firstCell = row.querySelector(
            ':scope > td:first-child, :scope > th:first-child'
        );

        if (!firstCell) return;

        let panel = firstCell.querySelector(
            '.ns-market-scout-history'
        );

        if (!panel) {
            panel = document.createElement('div');
            panel.className = 'ns-market-scout-history';

            panel.style.cssText = [
                'font-size:11px',
                'line-height:1.5',
                'margin-top:6px',
                'padding:5px',
                'border-top:1px solid rgba(128,128,128,0.5)',
                'white-space:normal'
            ].join(';');

            firstCell.appendChild(panel);
        }

        panel.replaceChildren();

        if (result.error) {
            panel.textContent = `API ERROR · ${result.error}`;
            panel.style.color = '#d44';
            return;
        }

        const heading = document.createElement('div');
        heading.style.fontWeight = '700';

        if (history.insufficient) {
            heading.textContent =
                'HISTORICAL SCORE · INSUFFICIENT DATA';
            heading.style.color = '#888';
        } else {
            const classification = classifyHistorical(
                history.scores.opportunity
            );

            heading.textContent =
                `${classification.label} · ${history.scores.opportunity}/100`;

            heading.style.color =
                classification.tone === 'premium' ? '#c99b00' :
                classification.tone === 'good' ? '#159447' :
                classification.tone === 'speculative' ? '#d58b00' :
                classification.tone === 'avoid' ? '#c44' :
                'inherit';
        }

        panel.appendChild(heading);

        const lines = [];

        if (!history.insufficient) {
            lines.push(
                `Historical opportunity score: ${history.scores.opportunity}/100`
            );

            lines.push(
                `Flip score: ${history.scores.flip}/100`
            );

            lines.push(
                `Hold score: ${history.scores.hold}/100`
            );
        }

        lines.push(
            `Recent median: ${history.recentMedian == null ? 'N/A' : formatMoney(history.recentMedian)}`
        );

        lines.push(
            `Previous median: ${history.previousMedian == null ? 'N/A' : formatMoney(history.previousMedian)}`
        );

        lines.push(
            `Ask vs recent median: ${history.askDiscount == null ? 'N/A' : `${(history.askDiscount * 100).toFixed(1)}%`}`
        );

        lines.push(
            `Momentum: ${history.momentum}`
        );

        if (history.momentumPct != null) {
            const sign =
                history.momentumDelta > 0 ? '+' : '';

            lines.push(
                `Median movement: ${sign}${formatMoney(history.momentumDelta)} (${sign}${history.momentumPct.toFixed(1)}%)`
            );
        }

        lines.push(
            `Liquidity: ${history.liquidity}`
        );

        lines.push(
            `Priced transactions: ${history.pricedCount} / ${history.eventCount} events`
        );

        lines.push(
            `Buyers / sellers: ${history.buyers} / ${history.sellers}`
        );

        if (history.concentration != null) {
            lines.push(
                `Participant concentration: ${(history.concentration * 100).toFixed(1)}%`
            );
        }

        lines.push(
            `History freshness: ${history.freshness.label}` +
            (
                history.freshness.ageDays == null
                    ? ''
                    : ` (${Math.floor(history.freshness.ageDays)} days)`
            )
        );

        if (history.apiMarketValue != null) {
            lines.push(
                `API market value: ${formatMoney(history.apiMarketValue)}`
            );
        }

        lines.forEach(text => {
            const line = document.createElement('div');
            line.textContent = text;
            panel.appendChild(line);
        });

        if (history.restrictions.length) {
            const restrictions = document.createElement('div');

            restrictions.style.cssText =
                'margin-top:3px;color:#d58b00;font-size:10px;';

            restrictions.textContent =
                `Scoring restrictions: ${history.restrictions.join('; ')}`;

            panel.appendChild(restrictions);
        }

        if (!history.insufficient) {
            const breakdown = document.createElement('details');
            breakdown.style.marginTop = '4px';

            const summary = document.createElement('summary');
            summary.textContent = 'Scoring breakdown';
            summary.style.cursor = 'pointer';

            const breakdownText = document.createElement('div');
            breakdownText.style.cssText =
                'font-size:10px;color:#888;margin-top:3px;';

            breakdownText.textContent = [
                `Discount: ${history.components.discount.toFixed(1)}/100`,
                `Liquidity: ${history.components.liquidity.toFixed(1)}/100`,
                `Momentum: ${history.components.momentum.toFixed(1)}/100`,
                `Bid support: ${history.components.bidSupport.toFixed(1)}/100`,
                `Market value: ${history.components.marketValue.toFixed(1)}/100`
            ].join(' · ');

            breakdown.append(summary, breakdownText);
            panel.appendChild(breakdown);
        }

        const note = document.createElement('div');

        note.style.cssText =
            'font-size:10px;color:#888;margin-top:4px;';

        note.textContent =
            `Unpriced events excluded: ${history.unpricedCount}. Historical scores are heuristic indicators, not predicted returns.`;

        panel.appendChild(note);
    }

    // ============================================================
    // CANDIDATE COLLECTION
    // ============================================================

    function getCandidates() {
        const rows = Array.from(
            document.querySelectorAll(
                'tr[data-market-scout-candidate="1"]'
            )
        ).filter(row => row.dataset.marketScoutHistoryDone !== '1');

        const unique = new Map();

        rows.forEach(row => {
            const cardId = row.dataset.marketScoutCardId;
            const season = row.dataset.marketScoutSeason;

            if (!cardId || !season) return;

            const key = `${cardId}:${season}`;

            if (!unique.has(key)) {
                unique.set(key, {
                    cardId,
                    season,
                    ask: Number(row.dataset.marketScoutAsk),
                    bid: parseMoney(row.dataset.marketScoutBid),
                    mv: parseMoney(row.dataset.marketScoutMv),
                    priority: Number(row.dataset.marketScoutPriority) || 0,
                    rows: []
                });
            }

            const candidate = unique.get(key);
            candidate.rows.push(row);
            candidate.priority = Math.max(
                candidate.priority,
                Number(row.dataset.marketScoutPriority) || 0
            );
        });

        // Process the strongest existing market signals first.
        return Array.from(unique.values()).sort(
            (a, b) => b.priority - a.priority
        );
    }

    // ============================================================
    // USER CONTROLS
    // ============================================================

    function setControls(analyseButton, stopButton, running) {
        analyseButton.disabled = running;
        analyseButton.style.opacity = running ? '0.5' : '1';

        stopButton.disabled = !running;
        stopButton.style.opacity = running ? '1' : '0.5';
    }

    function createControls() {
        const existingPanel = document.getElementById(
            'ns-market-scout-controls'
        );

        if (existingPanel) {
            existingPanel.remove();
        }

        const panel = document.createElement('div');
        panel.id = 'ns-market-scout-controls';

        panel.style.cssText = [
            'position:fixed',
            'right:16px',
            'bottom:16px',
            'z-index:99999',
            'background:#222',
            'color:#fff',
            'padding:12px',
            'border:1px solid #666',
            'border-radius:8px',
            'box-shadow:0 3px 12px rgba(0,0,0,0.35)',
            'font:12px Arial,sans-serif',
            'min-width:230px',
            'max-width:300px'
        ].join(';');

        const title = document.createElement('div');
        title.textContent = 'Market Scout v6.3';

        title.style.cssText =
            'font-weight:700;font-size:13px;margin-bottom:8px;';

        const description = document.createElement('div');

        description.textContent =
            'Coloured opportunities only · Junk-floor buys excluded';

        description.style.cssText =
            'font-size:10px;color:#bbb;margin-bottom:8px;';

        const analyseButton = document.createElement('button');

        analyseButton.textContent = 'Analyse / Retry Coloured Cards';

        analyseButton.style.cssText = [
            'width:100%',
            'padding:7px',
            'border:0',
            'border-radius:4px',
            'background:#168447',
            'color:#fff',
            'font-weight:700',
            'cursor:pointer'
        ].join(';');

        const stopButton = document.createElement('button');

        stopButton.textContent = 'Stop';
        stopButton.disabled = true;

        stopButton.style.cssText = [
            'width:100%',
            'padding:6px',
            'margin-top:5px',
            'border:0',
            'border-radius:4px',
            'background:#a33',
            'color:#fff',
            'cursor:pointer',
            'opacity:0.5'
        ].join(';');

        const status = document.createElement('div');

        status.textContent = 'Ready';
        status.style.cssText =
            'margin-top:8px;color:#ccc;line-height:1.4;';

        analyseButton.addEventListener('click', () => {
            runHistoryAnalysis({
                analyseButton,
                stopButton,
                status
            });
        });

        stopButton.addEventListener('click', () => {
            if (analysisController) {
                analysisController.abort();
            }
        });

        panel.append(
            title,
            description,
            analyseButton,
            stopButton,
            status
        );

        document.body.appendChild(panel);

        return {
            analyseButton,
            stopButton,
            status
        };
    }

    function wait(ms, signal) {
        return new Promise((resolve, reject) => {
            if (signal.aborted) {
                reject(
                    new DOMException('Aborted', 'AbortError')
                );
                return;
            }

            const timeout = setTimeout(() => {
                signal.removeEventListener('abort', onAbort);
                resolve();
            }, ms);

            function onAbort() {
                clearTimeout(timeout);

                reject(
                    new DOMException('Aborted', 'AbortError')
                );
            }

            signal.addEventListener('abort', onAbort, {
                once: true
            });
        });
    }

    // ============================================================
    // MAIN API ANALYSIS
    // ============================================================

    async function runHistoryAnalysis(controls) {
        const {
            analyseButton,
            stopButton,
            status
        } = controls;

        if (analysisRunning) return;

        const candidates = getCandidates();

        if (!candidates.length) {
            status.textContent =
                'No unanalysed eligible cards. Junk-floor buys and greyed-out cards are excluded.';
            return;
        }

        analysisRunning = true;
        analysisController = new AbortController();

        const signal = analysisController.signal;

        setControls(analyseButton, stopButton, true);

        let completed = 0;
        let failed = 0;

        status.textContent =
            `Analysing ${candidates.length} eligible coloured cards, highest-priority opportunities first...`;

        try {
            for (const card of candidates) {
                if (signal.aborted) break;

                status.textContent =
                    `Analysing ${completed + failed + 1} / ${candidates.length} · Card ${card.cardId}`;

                try {
                    const result = await fetchTradeHistory(
                        card,
                        signal
                    );

                    const history = analyseHistory(
                        result,
                        card
                    );

                    card.rows.forEach(row => {
                        addHistoryAnnotation(
                            row,
                            result,
                            history
                        );

                        row.dataset.marketScoutHistoryDone = '1';
                    });

                    completed++;
                } catch (error) {
                    if (
                        error.name === 'AbortError' ||
                        signal.aborted
                    ) {
                        break;
                    }

                    console.error(
                        '[Market Scout] API request failed:',
                        card.cardId,
                        error
                    );

                    const failure = {
                        error: error.message
                    };

                    card.rows.forEach(row => {
                        addHistoryAnnotation(
                            row,
                            failure,
                            null
                        );
                    });

                    failed++;
                }

                if (
                    completed + failed < candidates.length &&
                    !signal.aborted
                ) {
                    await wait(
                        CONFIG.apiDelayMs,
                        signal
                    );
                }
            }
        } catch (error) {
            if (error.name !== 'AbortError') {
                console.error(
                    '[Market Scout] Analysis error:',
                    error
                );
            }
        } finally {
            analysisRunning = false;
            analysisController = null;

            setControls(
                analyseButton,
                stopButton,
                false
            );

            if (signal.aborted) {
                status.textContent =
                    `Stopped. ${completed} analysed, ${failed} failed.`;
            } else {
                status.textContent =
                    `Finished. ${completed} analysed, ${failed} failed.`;
            }

            console.info(
                '[Market Scout] Historical analysis complete.',
                {
                    completed,
                    failed,
                    total: candidates.length
                }
            );
        }
    }

    // ============================================================
    // INITIALISE
    // ============================================================

    const tables = document.querySelectorAll(
        '.auctionstopcardstable, .auctionslisttable'
    );

    if (!tables.length) return;

    // Build rarity-relative MV distributions before annotating rows.
    // All valid rows contribute, including rows that will be greyed out.
    const rarityMarketValues =
        buildRarityMarketValueDistributions(tables);

    console.info(
        '[Market Scout] Rarity-relative MV distributions:',
        Object.fromEntries(rarityMarketValues)
    );

    tables.forEach(table => {
        processTable(table, rarityMarketValues);
    });

    const controls = createControls();

    const colouredRows = document.querySelectorAll(
        'tr[data-market-scout-candidate="1"]'
    ).length;

    const greyedRows = document.querySelectorAll(
        'tr[data-market-scout-faded="1"]'
    ).length;

    if (colouredRows > 0) {
        controls.status.textContent =
            `Found ${colouredRows} eligible rows; ${greyedRows} greyed-out rows skipped. Junk-floor buys excluded. Starting analysis...`;

        // Automatic analysis begins immediately after the legacy scan.
        // The queue contains only eligible coloured rows and is priority-sorted.
        runHistoryAnalysis(controls);
    } else {
        controls.status.textContent =
            `No eligible opportunities found. ${greyedRows} greyed-out rows skipped. Junk-floor buys excluded.`;
    }

})();
