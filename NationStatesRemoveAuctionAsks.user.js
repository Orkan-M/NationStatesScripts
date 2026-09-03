// ==UserScript==
// @name         NationStates - Single-Tab Continuous Auto-Remover
// @version      1.6
// @description  Removes your asks one at a time in a single browser tab.
// @author       Orks
// @match        https://www.nationstates.net/*
// @match        http://www.nationstates.net/*
// @grant        GM_setValue
// @grant        GM_getValue
// @run-at       document-end
// ==/UserScript==

(function () {
    'use strict';

    var VERSION = '1.6';

    var QUEUE_KEY = 'ns_auto_remove_queue';
    var INDEX_KEY = 'ns_auto_remove_index';
    var ACTIVE_KEY = 'ns_auto_remove_active';

    var ASK_PAGE = 'https://www.nationstates.net/page=deck/show_trades=asks';

    var advancing = false;


    // ============================================================
    // LOGGING
    // ============================================================

    function log(message) {
        console.log('[NS Auto-Remover v' + VERSION + '] ' + message);
    }


    // ============================================================
    // URL DETECTION
    // ============================================================

    function isAsksPage() {
        return window.location.href.indexOf('show_trades=asks') !== -1;
    }


    function isCardPage() {
        var url = window.location.href;

        if (url.indexOf('page=deck') === -1) {
            return false;
        }

        if (url.indexOf('card=') === -1) {
            return false;
        }

        if (url.indexOf('show_trades=asks') !== -1) {
            return false;
        }

        return true;
    }


    // ============================================================
    // QUEUE
    // ============================================================

    function getQueue() {
        var queue = GM_getValue(QUEUE_KEY, []);

        if (!Array.isArray(queue)) {
            return [];
        }

        return queue;
    }


    // ============================================================
    // FIND ASK CARD LINKS
    // ============================================================

    function getAskCardLinks() {
        var links;
        var i;
        var href;
        var cardUrls = [];

        /*
         * Your asks page contains links such as:
         *
         * /page=deck/card=6148167/season=4
         *
         * Each card appears twice (number + name), so we
         * remove duplicates.
         */

        links = document.querySelectorAll('a[href*="card="]');

        for (i = 0; i < links.length; i++) {

            href = links[i].href;

            if (!href) {
                continue;
            }

            /*
             * We require both card= and season=.
             *
             * This excludes the "View card: 3405894" link at
             * the top of your page.
             */

            if (href.indexOf('card=') === -1) {
                continue;
            }

            if (href.indexOf('season=') === -1) {
                continue;
            }

            if (cardUrls.indexOf(href) === -1) {
                cardUrls.push(href);
            }
        }

        return cardUrls;
    }


    // ============================================================
    // UI
    // ============================================================

    function updateStatus(message) {
        var status = document.getElementById('ns-auto-status');

        if (status) {
            status.textContent = message;
        }
    }


    function updateUI() {
        var queue = getQueue();
        var index = GM_getValue(INDEX_KEY, 0);
        var active = GM_getValue(ACTIVE_KEY, false);

        var startButton = document.getElementById('ns-auto-start');

        if (active) {

            updateStatus(
                'RUNNING - Card ' +
                (index + 1) +
                ' of ' +
                queue.length
            );

            if (startButton) {
                startButton.disabled = true;
                startButton.style.opacity = '0.5';
                startButton.textContent = 'RUNNING...';
            }

        } else {

            if (queue.length > 0) {

                updateStatus(
                    queue.length +
                    ' ask(s) detected - ready to start.'
                );

            } else {

                updateStatus(
                    'No asks detected.'
                );
            }

            if (startButton) {
                startButton.disabled = false;
                startButton.style.opacity = '1';

                if (queue.length > 0) {
                    startButton.textContent =
                        'START CONTINUOUS REMOVE (' +
                        queue.length +
                        ')';
                } else {
                    startButton.textContent = 'START';
                }
            }
        }
    }


    function createUI() {

        var existing;
        var panel;
        var title;
        var status;
        var startButton;
        var stopButton;

        if (!document.body) {
            return false;
        }

        existing = document.getElementById('ns-auto-panel');

        if (existing) {
            updateUI();
            return true;
        }


        // --------------------------------------------------------
        // PANEL
        // --------------------------------------------------------

        panel = document.createElement('div');

        panel.id = 'ns-auto-panel';

        panel.style.position = 'fixed';
        panel.style.top = '20px';
        panel.style.right = '20px';
        panel.style.width = '320px';
        panel.style.padding = '15px';
        panel.style.backgroundColor = '#222222';
        panel.style.color = '#ffffff';
        panel.style.border = '3px solid #0088ff';
        panel.style.borderRadius = '8px';
        panel.style.boxShadow = '0 5px 20px rgba(0,0,0,0.7)';
        panel.style.zIndex = '2147483647';
        panel.style.fontFamily = 'Arial, sans-serif';
        panel.style.fontSize = '14px';
        panel.style.textAlign = 'left';
        panel.style.display = 'block';
        panel.style.visibility = 'visible';
        panel.style.opacity = '1';


        // --------------------------------------------------------
        // TITLE
        // --------------------------------------------------------

        title = document.createElement('div');

        title.textContent =
            'NS AUTO-REMOVER v' + VERSION;

        title.style.fontSize = '19px';
        title.style.fontWeight = 'bold';
        title.style.color = '#00aaff';
        title.style.marginBottom = '10px';

        panel.appendChild(title);


        // --------------------------------------------------------
        // STATUS
        // --------------------------------------------------------

        status = document.createElement('div');

        status.id = 'ns-auto-status';

        status.textContent = 'Detecting asks...';

        status.style.backgroundColor = '#333333';
        status.style.padding = '9px';
        status.style.marginBottom = '10px';
        status.style.borderRadius = '4px';

        panel.appendChild(status);


        // --------------------------------------------------------
        // START BUTTON
        // --------------------------------------------------------

        startButton = document.createElement('button');

        startButton.id = 'ns-auto-start';

        startButton.type = 'button';

        startButton.textContent = 'START';

        startButton.style.display = 'block';
        startButton.style.width = '100%';
        startButton.style.padding = '13px';
        startButton.style.marginBottom = '8px';
        startButton.style.backgroundColor = '#0088ff';
        startButton.style.color = '#ffffff';
        startButton.style.border = 'none';
        startButton.style.borderRadius = '5px';
        startButton.style.cursor = 'pointer';
        startButton.style.fontSize = '15px';
        startButton.style.fontWeight = 'bold';

        startButton.addEventListener(
            'click',
            startProcess
        );

        panel.appendChild(startButton);


        // --------------------------------------------------------
        // STOP BUTTON
        // --------------------------------------------------------

        stopButton = document.createElement('button');

        stopButton.id = 'ns-auto-stop';

        stopButton.type = 'button';

        stopButton.textContent = 'STOP / RESET';

        stopButton.style.display = 'block';
        stopButton.style.width = '100%';
        stopButton.style.padding = '11px';
        stopButton.style.backgroundColor = '#cc3333';
        stopButton.style.color = '#ffffff';
        stopButton.style.border = 'none';
        stopButton.style.borderRadius = '5px';
        stopButton.style.cursor = 'pointer';
        stopButton.style.fontSize = '14px';
        stopButton.style.fontWeight = 'bold';

        stopButton.addEventListener(
            'click',
            stopProcess
        );

        panel.appendChild(stopButton);


        // --------------------------------------------------------
        // ADD TO PAGE
        // --------------------------------------------------------

        document.body.appendChild(panel);

        log('UI CREATED SUCCESSFULLY.');

        updateUI();

        return true;
    }


    // ============================================================
    // START
    // ============================================================

    function startProcess() {

        var cardLinks;

        cardLinks = getAskCardLinks();

        log(
            'Found ' +
            cardLinks.length +
            ' unique ask card(s).'
        );

        if (cardLinks.length === 0) {

            alert(
                'No ask cards were found on this page.'
            );

            return;
        }


        console.log(
            '[NS Auto-Remover] Queue:',
            cardLinks
        );


        GM_setValue(
            QUEUE_KEY,
            cardLinks
        );

        GM_setValue(
            INDEX_KEY,
            0
        );

        GM_setValue(
            ACTIVE_KEY,
            true
        );


        updateUI();


        log(
            'Starting queue with card 1 of ' +
            cardLinks.length
        );


        window.location.href = cardLinks[0];
    }


    // ============================================================
    // STOP / RESET
    // ============================================================

    function stopProcess() {

        GM_setValue(
            ACTIVE_KEY,
            false
        );

        GM_setValue(
            QUEUE_KEY,
            []
        );

        GM_setValue(
            INDEX_KEY,
            0
        );

        advancing = false;

        updateUI();

        log('Queue stopped and reset.');
    }


    // ============================================================
    // ADVANCE TO NEXT CARD
    // ============================================================

    function advanceQueue(reason) {

        var queue;
        var index;

        if (advancing) {
            log('Already advancing. Ignoring duplicate request.');
            return;
        }

        advancing = true;


        queue = getQueue();

        index = GM_getValue(
            INDEX_KEY,
            0
        );


        index = index + 1;


        // --------------------------------------------------------
        // MORE CARDS
        // --------------------------------------------------------

        if (index < queue.length) {

            GM_setValue(
                INDEX_KEY,
                index
            );

            log(
                'Advancing to card ' +
                (index + 1) +
                ' of ' +
                queue.length +
                ' (' +
                reason +
                ')'
            );

            window.location.href = queue[index];

            return;
        }


        // --------------------------------------------------------
        // FINISHED
        // --------------------------------------------------------

        log(
            'ALL CARDS PROCESSED. Returning to asks page.'
        );


        GM_setValue(
            ACTIVE_KEY,
            false
        );

        GM_setValue(
            QUEUE_KEY,
            []
        );

        GM_setValue(
            INDEX_KEY,
            0
        );


        window.location.href = ASK_PAGE;
    }


    // ============================================================
    // FIND ORKSIAN'S ASK
    // ============================================================

    function findOrksianRow() {

        var rows;
        var i;
        var row;
        var nameBlock;
        var nationLinks;
        var rowText;


        rows = document.querySelectorAll(
            'tr.cardauctionunmatchedrow-ask, ' +
            '.cardauctionunmatchedrow-ask, ' +
            'tr[class*="-ask"]'
        );


        for (i = 0; i < rows.length; i++) {

            row = rows[i];


            // ----------------------------------------------------
            // METHOD 1: .nnameblock
            // ----------------------------------------------------

            nameBlock =
                row.querySelector('.nnameblock');

            if (nameBlock) {

                if (
                    nameBlock.textContent
                        .replace(/^\s+|\s+$/g, '')
                        .toLowerCase() === 'orksian'
                ) {
                    return row;
                }
            }


            // ----------------------------------------------------
            // METHOD 2: Orksian nation link
            // ----------------------------------------------------

            nationLinks =
                row.querySelectorAll(
                    'a[href*="nation=orksian"]'
                );

            if (nationLinks.length > 0) {
                return row;
            }


            // ----------------------------------------------------
            // METHOD 3: Plain text fallback
            // ----------------------------------------------------

            rowText =
                row.textContent
                    .replace(/^\s+|\s+$/g, '')
                    .toLowerCase();

            if (
                rowText.indexOf('orksian') !== -1
            ) {
                return row;
            }
        }


        return null;
    }


    // ============================================================
    // PROCESS CURRENT CARD
    // ============================================================

    function processCard() {

        var active;
        var queue;
        var index;

        var scanInterval;
        var startTime;

        active = GM_getValue(
            ACTIVE_KEY,
            false
        );


        if (!active) {

            log(
                'Card page loaded but auto-remover is inactive.'
            );

            return;
        }


        queue = getQueue();

        index = GM_getValue(
            INDEX_KEY,
            0
        );


        log(
            'Processing card ' +
            (index + 1) +
            ' of ' +
            queue.length
        );


        startTime = new Date().getTime();


        // --------------------------------------------------------
        // WAIT FOR AUCTION ROWS
        // --------------------------------------------------------

        scanInterval = setInterval(
            function () {

                var rows;
                var matchedRow;
                var priceElement;
                var buttonInterval;
                var buttonStartTime;


                // Check if user stopped the process.
                if (
                    !GM_getValue(
                        ACTIVE_KEY,
                        false
                    )
                ) {
                    clearInterval(scanInterval);

                    log(
                        'Process was stopped.'
                    );

                    return;
                }


                rows = document.querySelectorAll(
                    'tr.cardauctionunmatchedrow-ask, ' +
                    '.cardauctionunmatchedrow-ask, ' +
                    'tr[class*="-ask"]'
                );


                // ------------------------------------------------
                // Page has not finished loading its auction table.
                // ------------------------------------------------

                if (rows.length === 0) {

                    if (
                        new Date().getTime() -
                        startTime >
                        10000
                    ) {

                        clearInterval(
                            scanInterval
                        );

                        log(
                            'Timed out waiting for auction rows.'
                        );

                        advanceQueue(
                            'auction rows timeout'
                        );
                    }

                    return;
                }


                clearInterval(scanInterval);


                // ------------------------------------------------
                // Find Orksian's ask.
                // ------------------------------------------------

                matchedRow =
                    findOrksianRow();


                if (!matchedRow) {

                    log(
                        'No Orksian ask found on this card.'
                    );

                    advanceQueue(
                        'Orksian ask not found'
                    );

                    return;
                }


                log(
                    'Found Orksian ask.'
                );


                // ------------------------------------------------
                // Find clickable price.
                // ------------------------------------------------

                priceElement =
                    matchedRow.querySelector(
                        '.cardprice'
                    );


                if (!priceElement) {

                    log(
                        'Could not find card price element.'
                    );

                    advanceQueue(
                        'price element not found'
                    );

                    return;
                }


                log(
                    'Clicking Orksian ask price.'
                );


                priceElement.click();


                // ------------------------------------------------
                // Wait for REMOVE button.
                // ------------------------------------------------

                buttonStartTime =
                    new Date().getTime();


                buttonInterval = setInterval(
                    function () {

                        var removeButton;


                        if (
                            !GM_getValue(
                                ACTIVE_KEY,
                                false
                            )
                        ) {

                            clearInterval(
                                buttonInterval
                            );

                            return;
                        }


                        removeButton =
                            document.getElementById(
                                'remove_price_button'
                            );


                        if (!removeButton) {

                            removeButton =
                                document.querySelector(
                                    'button[name="remove_ask_price"]'
                                );
                        }


                        if (!removeButton) {

                            removeButton =
                                document.querySelector(
                                    'input[name="remove_ask_price"]'
                                );
                        }


                        // ----------------------------------------
                        // Found REMOVE button.
                        // ----------------------------------------

                        if (removeButton) {

                            clearInterval(
                                buttonInterval
                            );


                            log(
                                'REMOVE button found. Clicking.'
                            );


                            removeButton.click();


                            /*
                             * Give NationStates a short amount
                             * of time to process the removal.
                             */

                            setTimeout(
                                function () {

                                    advanceQueue(
                                        'ask removed'
                                    );

                                },
                                1000
                            );


                            return;
                        }


                        // ----------------------------------------
                        // Remove button timeout.
                        // ----------------------------------------

                        if (
                            new Date().getTime() -
                            buttonStartTime >
                            10000
                        ) {

                            clearInterval(
                                buttonInterval
                            );

                            log(
                                'Timed out waiting for REMOVE button.'
                            );

                            advanceQueue(
                                'remove button timeout'
                            );
                        }

                    },
                    100
                );

            },
            100
        );
    }


    // ============================================================
    // INITIALISE
    // ============================================================

    function initialise() {

        log(
            'Script loaded.'
        );

        log(
            'URL: ' +
            window.location.href
        );


        // --------------------------------------------------------
        // ASKS PAGE
        // --------------------------------------------------------

        if (isAsksPage()) {

            log(
                'ASKS PAGE DETECTED.'
            );


            /*
             * Keep trying to create the UI until the page body
             * definitely exists.
             */

            var attempts = 0;

            var uiInterval = setInterval(
                function () {

                    attempts = attempts + 1;


                    if (createUI()) {

                        clearInterval(
                            uiInterval
                        );

                        log(
                            'ASKS PAGE UI READY.'
                        );

                        return;
                    }


                    if (attempts >= 100) {

                        clearInterval(
                            uiInterval
                        );

                        log(
                            'ERROR: Could not create UI.'
                        );

                        alert(
                            'NS Auto-Remover v1.6 could not create its UI.'
                        );
                    }

                },
                100
            );


            return;
        }


        // --------------------------------------------------------
        // CARD PAGE
        // --------------------------------------------------------

        if (isCardPage()) {

            log(
                'CARD PAGE DETECTED.'
            );


            setTimeout(
                function () {
                    processCard();
                },
                500
            );


            return;
        }


        log(
            'Not an asks page or card page.'
        );
    }


    // ============================================================
    // START SCRIPT
    // ============================================================

    if (
        document.readyState === 'loading'
    ) {

        document.addEventListener(
            'DOMContentLoaded',
            initialise
        );

    } else {

        initialise();
    }

})();
