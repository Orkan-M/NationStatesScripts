// ==UserScript==
// @name         NationStates - Single-Tab Continuous Auto-Remover
// @namespace    http://tampermonkey.net
// @version      1.5
// @description  Processes your entire asks list sequentially inside a single tab to completely bypass pop-up blockers
// @author       Orks
// @match        *://*.nationstates.net/*
// @grant        GM_setValue
// @grant        GM_getValue
// @run-at       document-end
// ==/UserScript==

(function() {
    'use strict';

    const currentUrl = window.location.href;

    // --- PART 1: RUNS ON THE TRADES LIST PAGE ---
    if (currentUrl.includes('show_trades=asks')) {

        // Remove any old buttons to avoid duplicates
        const oldBtn = document.getElementById('bulk-clear-asks-btn');
        if (oldBtn) oldBtn.remove();

        const btn = document.createElement('button');
        btn.id = 'bulk-clear-asks-btn';
        btn.innerHTML = '⚡ START CONTINUOUS REMOVE';
        btn.style = 'position: fixed; top: 10px; right: 10px; z-index: 9999; padding: 12px; background: #0088FF; color: white; border: none; cursor: pointer; font-weight: bold; border-radius: 4px; box-shadow: 0px 4px 10px rgba(0,0,0,0.5); font-size: 14px;';
        document.body.appendChild(btn);

        btn.addEventListener('click', () => {
            // Collect all unique card links from the page
            const cardLinks = Array.from(document.querySelectorAll('a.cardnameblock[href*="card="]')).map(a => a.href);

            if (cardLinks.length === 0) {
                alert("No active asks found on this page!");
                return;
            }

            console.log(`[NS Script] Saving ${cardLinks.length} links to memory and starting loop.`);

            // Save the list of links and set the starting index to 0
            GM_setValue('ns_card_queue', cardLinks);
            GM_setValue('ns_queue_index', 0);
            GM_setValue('ns_script_active', true);

            // Immediately redirect this current tab to the first card
            window.location.href = cardLinks[0];
        });
    }

    // --- PART 2: RUNS ON EACH INDIVIDUAL CARD PAGE ---
    if (currentUrl.includes('page=deck') && currentUrl.includes('card=')) {
        // Check if the auto-remover loop is currently active
        const isActive = GM_getValue('ns_script_active', false);
        if (!isActive) return;

        console.log("[NS Script] Card processing page active in loop.");

        function advanceQueue() {
            const queue = GM_getValue('ns_card_queue', []);
            let index = GM_getValue('ns_queue_index', 0);

            index++; // Move to the next card in the array

            if (index < queue.length) {
                GM_setValue('ns_queue_index', index);
                console.log(`[NS Script] Loading next card index: ${index}`);
                window.location.href = queue[index]; // Redirect to next card
            } else {
                // Done! Clean up memory and head back to the main list
                console.log("[NS Script] All cards processed successfully!");
                GM_setValue('ns_script_active', false);
                window.location.href = 'https://nationstates.net';
            }
        }

        // Scan the page dynamically for the auction rows
        const executionInterval = setInterval(() => {
            const rows = document.querySelectorAll('.cardauctionunmatchedrow-ask, tr[class*="-ask"]');

            if (rows.length > 0) {
                clearInterval(executionInterval);

                let matchedRow = null;
                rows.forEach(row => {
                    const nameBlock = row.querySelector('.nnameblock');
                    if (nameBlock && nameBlock.textContent.trim().toLowerCase() === 'orksian') {
                        matchedRow = row;
                    }
                });

                if (matchedRow) {
                    const priceSpan = matchedRow.querySelector('.cardprice');
                    if (priceSpan) {
                        priceSpan.click();

                        // Look for the remove button to click it
                        const buttonInterval = setInterval(() => {
                            const removeButton = document.getElementById('remove_price_button') || document.querySelector('button[name="remove_ask_price"]');
                            if (removeButton) {
                                clearInterval(buttonInterval);
                                removeButton.click();

                                // After clicking remove, wait for the form submission, then load next card
                                setTimeout(() => {
                                    advanceQueue();
                                }, 300);
                            }
                        }, 30);
                    }
                } else {
                    // Orksian row not found on this card, skip immediately
                    console.log("[NS Script] 'Orksian' not found on this card. Skipping.");
                    advanceQueue();
                }
            }
        }, 50);

        // Fallback safety trigger: if a card page fails to load or has no asks at all after 3 seconds, skip it
        setTimeout(() => {
            const rowsCheck = document.querySelectorAll('.cardauctionunmatchedrow-ask, tr[class*="-ask"]');
            if (rowsCheck.length === 0) {
                console.log("[NS Script] Page timeout or empty page. Skipping.");
                advanceQueue();
            }
        }, 3000);
    }
})();
