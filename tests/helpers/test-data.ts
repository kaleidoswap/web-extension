/**
 * Test data constants for KaleidoSwap extension tests
 */

export const TEST_CREDENTIALS = {
    password: 'TestPassword123!',
    weakPassword: 'weak',
    invalidPassword: 'wrongpass',
} as const;

export const TEST_NOSTR = {
    // Test keys - DO NOT USE IN PRODUCTION
    privateKeyHex: '0000000000000000000000000000000000000000000000000000000000000001',
    privateKeyNsec: 'nsec1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq9eu3jd',
    publicKeyHex: '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798',
    publicKeyNpub: 'npub10xtxzel8ak8wn84p97wdf9f5e8uk4t58zj8e6q95e5h5k5rtxqfqaw2qkp',
} as const;

export const TEST_ADDRESSES = {
    bitcoin: {
        legacy: '1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa',
        segwit: 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq',
        taproot: 'bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr',
    },
    lightning: {
        invoice: 'lnbc1pvjluezsp5zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zygshp58yjmdan79s6qqdhdzgynm4zwqd5d7xmw5fk98klysy043l2ahrqspp5qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqypqdq5xysxxatsyp3k7enxv4jsxqzpuaztrnwngzn3kdzw5hydlzf03qdgm2hdq27cqv3agm2awhz5se903vruatfhq77w3ls4evs3ch9zw97j25emudupq63nyw24cg27h2rspfj9srp',
        address: 'lnurl1dp68gurn8ghj7um9wfmxjcm99e3k7mf0v9cxj0m385ekvcenxc6r2c35xvukxefcv5mkvv34x5ekzd3ev56nyd3hxqurzepexejxxepnxscrvwfnv9nxzcn9xq6xyefhvgcxxcmyxymnserxfq5fns',
    },
    rgb: {
        invoice: 'rgb1qyfe883hey6jrgj2xvk5g3dfmfqfzm3y5684w9p0vcnz5p7m5p7sl2qkx3',
    },
} as const;

export const TEST_ASSETS = [
    {
        id: 'btc',
        name: 'Bitcoin',
        ticker: 'BTC',
        balance: '0.00123456',
        usdValue: '50.00',
        network: 'Lightning',
        icon: '₿',
    },
    {
        id: 'rgb20-usdt',
        name: 'Tether USD',
        ticker: 'USDT',
        balance: '100.00',
        usdValue: '100.00',
        network: 'RGB',
        icon: '₮',
    },
] as const;

export const TEST_TRANSACTIONS = [
    {
        id: 'tx1',
        type: 'received',
        asset: 'BTC',
        amount: '+0.001',
        timestamp: Date.now() - 3600000, // 1 hour ago
        status: 'confirmed',
    },
    {
        id: 'tx2',
        type: 'sent',
        asset: 'USDT',
        amount: '-10.00',
        timestamp: Date.now() - 7200000, // 2 hours ago
        status: 'pending',
    },
] as const;

export const TEST_NODE_CONFIG = {
    url: 'http://localhost:3001',
    apiUrl: 'http://localhost:3001/api',
} as const;

// Mock address / invoice constants used in withdraw and deposit spec files.
// These were previously exported from the now-deleted mock-background helper.
export const MOCK_RGB_ASSET_ID = 'rgb:usdt';
export const MOCK_RGB_BRL_ASSET_ID = 'rgb:brl';
export const MOCK_BTC_ADDRESS = 'bcrt1qtestmockaddress0000000000000000000000000';
export const MOCK_SPARK_ADDRESS = 'spark:alice:invoice';
export const MOCK_ARK_ADDRESS = 'ark:alice:instant';
export const MOCK_BOARDING_ADDRESS = 'bcrt1qboardingmockaddress0000000000000000000';
export const MOCK_LIGHTNING_INVOICE = 'lnmockbtcinvoice';
export const MOCK_RGB_LIGHTNING_INVOICE = 'lnmockrgbinvoice';
export const MOCK_RGB_INVOICE = 'rgb1mockinvoice';
export const MOCK_PAYMENT_HASH = 'mock-payment-hash';
export const MOCK_RECIPIENT_ID = 'blind:mock-recipient-id';
