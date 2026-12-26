
// ==UserScript==
// @name         NationStates Card Market Scout
// @namespace    Orks
// @version      6.0
// @description  Separately scores NationStates card flipping and holding opportunities using current asks, bids and Market Value.
// @author       Orks
// @match        https://*.nationstates.net/*show_market=cards*
// @match        https://*.nationstates.net/*show_market=auctions*
// @grant        none
// ==/UserScript==

(() => {
    'use strict';

    const CONFIG = {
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

        const rarity = match[1]
            .toUpperCase()
            .replace(/[\s]+/g, '-');

        return rarity === 'ULTRA-RARE' ? rarity : rarity;
    }

    function clamp(value, min = 0, max = 1) {
        return Math.min(max, Math.max(min, value));
    }

    function scoreCard(ask, bid, mv) {
        const discount = clamp(1 - ask / mv);

        const bidSupport =
            bid != null && ask > 0
                ? clamp(bid / ask)
                : 0;

        const discountScore =
            clamp(discount / CONFIG.discountForFullScore) * 100;

        // Heuristic attractiveness scores, not probabilities or promised returns.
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

    function classifyFlip(metrics) {
        const c = CONFIG.flip;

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

    function classifyHold(metrics) {
        const c = CONFIG.hold;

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

        if (!firstCell) return;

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
    }

    function fade(row) {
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

    function processTable(table) {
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

            const rarity = getRarity(row);

            if (!rarity || !(rarity in JUNK_VALUES)) {
                fade(row);
                row.dataset.marketScoutProcessed = '1';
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

            // No valid ask or MV means no reliable buy evaluation.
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

            const metrics = scoreCard(ask, bid, mv);

            const labels = [];

            let strongestTone = 'neutral';
            let priority = 0;

            const junkValue = JUNK_VALUES[rarity];

            if (ask <= junkValue) {
                labels.push(
                    `JUNK FLOOR BUY ${junkValue.toFixed(2)}`
                );

                strongestTone = 'junk';
                priority = 1;
            }

            const flip = classifyFlip(metrics);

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

            const hold = classifyHold(metrics);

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
                ask >= mv * CONFIG.overpriced.askToMv &&
                (
                    bid == null ||
                    bidToAsk < CONFIG.overpriced.maxBidToAsk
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
                    `Discount to MV: ${(metrics.discount * 100).toFixed(1)}%`,
                    `Bid support (bid ÷ ask): ${(metrics.bidSupport * 100).toFixed(1)}%`,
                    `Flip score: ${metrics.flipScore}/100 (heuristic)`,
                    `Hold score: ${metrics.holdScore}/100 (heuristic)`,
                    'Scores are indicators, not predicted returns or guarantees.'
                ].join('\n');

                addAnnotation(
                    row,
                    labels,
                    tooltip,
                    strongestTone
                );
            }

            row.dataset.marketScoutProcessed = '1';
        }

        console.info('[Market Scout] Scan complete.');
    }

    const tables = document.querySelectorAll(
        '.auctionstopcardstable, .auctionslisttable'
    );

    if (!tables.length) return;

    tables.forEach(processTable);
})();
