'use strict';
// The only 3.0 desktop entry. Default composition obtains a short-lived
// session in the main process. No renderer argument selects a provider.
const PRODUCT_ENGINE = 'qfr.product-session.v1';
const flavor = require('./build-flavor');
if (PRODUCT_ENGINE !== 'qfr.product-session.v1' || flavor.BUILD_FLAVOR !== 'production' ||
    flavor.TEST_CLIENT_SHA256 !== '') throw new Error('Invalid product configuration');
require('./product-window.cjs').start(require('electron'));
