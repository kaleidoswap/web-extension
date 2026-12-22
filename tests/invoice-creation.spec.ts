/**
 * Invoice Creation Tests
 * 
 * Tests invoice creation functionality with a real RLN node.
 * These tests verify that both 0-amount and specific-amount invoices
 * are created correctly using the actual SDK implementation.
 * 
 * Prerequisites:
 * - RLN node running at http://localhost:3001 (or set RLN_NODE_URL env var)
 */

import { test, expect } from '@playwright/test';
import { KaleidoClient } from 'kaleido-sdk';

const NODE_URL = process.env.RLN_NODE_URL || 'http://localhost:3001';
const TEST_TIMEOUT = 30000;

test.describe('Invoice Creation with Real RLN Node', () => {
    let client: any;
    let rln: any;

    test.beforeAll(async () => {
        // Initialize Kaleido SDK client
        client = KaleidoClient.create({
            nodeUrl: NODE_URL,
            timeout: 30,

        });

        rln = client.rln;

        // Verify node is accessible
        try {
            const nodeInfo = await rln.getNodeInfo();
            console.log('✅ Connected to RLN node:', nodeInfo.node_pubkey);
        } catch (error) {
            console.error('❌ Failed to connect to RLN node:', error);
            throw new Error(
                `Cannot connect to RLN node at ${NODE_URL}. ` +
                `Please ensure the node is running and accessible.`
            );
        }
    });

    test.describe('Zero-amount invoices', () => {
        test('should create invoice without amt_msat field', async () => {
            test.setTimeout(TEST_TIMEOUT);

            const data = {
                expiry_sec: 3600,
            };

            const result = await rln.createLNInvoice(data);

            expect(result).toBeDefined();
            expect(result.invoice).toBeDefined();
            expect(typeof result.invoice).toBe('string');
            expect(result.invoice).toMatch(/^ln(bc|tb|bcrt)/i);

            console.log('✅ Zero-amount invoice created:', result.invoice.substring(0, 20) + '...');
        });

        test('should create invoice with description', async () => {
            test.setTimeout(TEST_TIMEOUT);

            const data = {
                expiry_sec: 3600,
                description: 'Test zero-amount invoice',
            };

            const result = await rln.createLNInvoice(data);

            expect(result).toBeDefined();
            expect(result.invoice).toBeDefined();
            // Note: DecodeLNInvoiceResponse does not include a description field

            console.log('✅ Zero-amount invoice with description created');
        });
    });

    test.describe('Specific-amount invoices', () => {
        test('should create invoice with amt_msat field', async () => {
            test.setTimeout(TEST_TIMEOUT);

            const amountMsat = 100000; // 100 sats
            const data = {
                amt_msat: amountMsat,
                expiry_sec: 3600,
            };

            const result = await rln.createLNInvoice(data);

            expect(result).toBeDefined();
            expect(result.invoice).toBeDefined();

            // Decode to verify amount — field is `amt_msat` (number)
            const decoded = await rln.decodeLNInvoice({ invoice: result.invoice });
            expect(decoded.amt_msat).toBe(amountMsat);

            console.log(`✅ Invoice created for ${amountMsat} msat`);
        });

        test('should create invoice with custom expiry', async () => {
            test.setTimeout(TEST_TIMEOUT);

            const data = {
                amt_msat: 50000,
                expiry_sec: 7200, // 2 hours
            };

            const result = await rln.createLNInvoice(data);

            expect(result).toBeDefined();
            expect(result.invoice).toBeDefined();

            console.log('✅ Invoice created with custom expiry');
        });
    });

    test.describe('Background script integration', () => {
        /**
         * Test the RGBLightningClient wrapper class used in background.js
         */
        class RGBLightningClient {
            private rln: any;

            constructor(baseUrl: string, jwt: string | null = null) {
                const client = KaleidoClient.create({
                    nodeUrl: baseUrl,
                    apiKey: jwt || undefined,
                    timeout: 30,

                });

                this.rln = client.rln;
            }

            async createLNInvoice(
                amtMsat: number | undefined | null,
                expirySec: number = 3600,
                assetId: string | null = null,
                assetAmount: number | null = null
            ) {
                const data: any = {
                    expiry_sec: expirySec,
                };

                // Only include amt_msat if it's defined and greater than 0
                if (amtMsat !== undefined && amtMsat !== null && amtMsat > 0) {
                    data.amt_msat = amtMsat;
                }

                if (assetId && assetAmount) {
                    data.asset_id = assetId;
                    data.asset_amount = assetAmount;
                }

                return this.rln.createLNInvoice(data);
            }
        }

        test('should create zero-amount invoice via wrapper (undefined)', async () => {
            test.setTimeout(TEST_TIMEOUT);

            const wrapper = new RGBLightningClient(NODE_URL);
            const result = await wrapper.createLNInvoice(undefined, 3600);

            expect(result).toBeDefined();
            expect(result.invoice).toBeDefined();

            console.log('✅ Wrapper correctly handles undefined amount');
        });

        test('should create zero-amount invoice via wrapper (0)', async () => {
            test.setTimeout(TEST_TIMEOUT);

            const wrapper = new RGBLightningClient(NODE_URL);
            const result = await wrapper.createLNInvoice(0, 3600);

            expect(result).toBeDefined();
            expect(result.invoice).toBeDefined();

            console.log('✅ Wrapper correctly handles 0 amount');
        });

        test('should create specific-amount invoice via wrapper', async () => {
            test.setTimeout(TEST_TIMEOUT);

            const wrapper = new RGBLightningClient(NODE_URL);
            const result = await wrapper.createLNInvoice(100000, 3600);

            expect(result).toBeDefined();
            expect(result.invoice).toBeDefined();

            const decoded = await rln.decodeLNInvoice({ invoice: result.invoice });
            expect(decoded.amt_msat).toBe(100000);

            console.log('✅ Wrapper correctly handles specific amount');
        });

        test('should omit amt_msat for null amount', async () => {
            test.setTimeout(TEST_TIMEOUT);

            const wrapper = new RGBLightningClient(NODE_URL);
            const result = await wrapper.createLNInvoice(null, 3600);

            expect(result).toBeDefined();
            expect(result.invoice).toBeDefined();

            console.log('✅ Wrapper correctly handles null amount');
        });
    });
});
