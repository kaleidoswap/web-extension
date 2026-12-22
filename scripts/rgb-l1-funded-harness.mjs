#!/usr/bin/env node
import 'fake-indexeddb/auto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import init, {
  init as rgbInit,
  generateKeys,
  restoreKeys,
  WasmWallet,
} from '@utexo/rgb-lib-wasm';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(__dirname, '..');
const wasmPath = join(repoRoot, 'node_modules/@utexo/rgb-lib-wasm/rgb_lib_wasm_bindings_bg.wasm');

const mode = process.argv[2] ?? 'prepare';
const stateDir = process.env.RGB_L1_FUNDED_STATE_DIR || join(repoRoot, '.qa-state/rgb-l1-funded');
const statePath = join(stateDir, 'state.json');
const reportPath = process.env.RGB_L1_FUNDED_REPORT_PATH || join(repoRoot, 'test-results/qa/rgb-l1-funded/funded-report.md');
const networkName = process.env.RGB_L1_NETWORK || 'signet';
const indexerUrl = process.env.RGB_L1_INDEXER_URL || 'https://esplora.mutinynet.kaleidoswap.com';
const faucetUrl = process.env.MUTINYNET_FAUCET_URL || 'https://faucet.mutinynet.com';
const faucetSats = Number(process.env.MUTINYNET_FAUCET_SATS || '100000');
const minIssuerSats = Number(process.env.RGB_L1_FUNDED_MIN_ISSUER_SATS || '10000');
const assetAmount = Number(process.env.RGB_L1_FUNDED_ASSET_AMOUNT || '1000');
const sendAmount = Number(process.env.RGB_L1_FUNDED_SEND_AMOUNT || '100');
const withdrawAmount = Number(process.env.RGB_L1_FUNDED_WITHDRAW_AMOUNT || '25');
const vssEnabled = process.env.RGB_L1_VSS_ENABLED !== '0';
const vssServerUrl = process.env.RGB_L1_VSS_SERVER_URL || 'https://vss.kaleidoswap.com/vss';
const transportEndpoints = (process.env.RGB_L1_TRANSPORT_ENDPOINTS || 'https://proxy.iriswallet.com/0.2/json-rpc')
  .split(',')
  .map((endpoint) => endpoint.trim())
  .filter(Boolean);
const backupPassword = process.env.RGB_L1_BACKUP_PASSWORD || 'kaleido-rgb-l1-funded-qa';

function rgbNetwork(network) {
  switch (String(network).toLowerCase()) {
    case 'signet':
    case 'mutinynet':
    case 'signetcustom':
      return 'SignetCustom';
    case 'testnet':
      return 'Testnet';
    case 'regtest':
      return 'Regtest';
    case 'mainnet':
    case 'bitcoin':
      return 'Mainnet';
    default:
      throw new Error(`Unsupported RGB_L1_NETWORK: ${network}`);
  }
}

function jsonReplacer(_key, value) {
  return typeof value === 'bigint' ? value.toString() : value;
}

function printJson(value) {
  console.log(JSON.stringify(value, jsonReplacer, 2));
}

function asNum(value) {
  if (typeof value === 'bigint') return Number(value);
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function btcTotal(balance) {
  const v = balance?.vanilla ?? balance;
  const c = balance?.colored ?? {};
  return asNum(v?.spendable ?? v?.settled ?? v?.total) + asNum(c?.spendable ?? c?.settled ?? 0);
}

function normalizeAssetId(raw) {
  return raw?.assetId ?? raw?.asset_id ?? raw?.id ?? raw?.asset?.assetId ?? raw?.asset?.asset_id ?? null;
}

async function sleep(ms) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

function getAuthHeader() {
  if (process.env.MUTINYNET_FAUCET_TOKEN) return `Bearer ${process.env.MUTINYNET_FAUCET_TOKEN}`;
  if (process.env.MUTINYNET_L402_CREDENTIAL) return `L402 ${process.env.MUTINYNET_L402_CREDENTIAL}`;
  return null;
}

async function requestMutinynetFunds(address) {
  const authorization = getAuthHeader();
  if (!authorization) {
    const err = new Error('BLOCKED: set MUTINYNET_FAUCET_TOKEN or MUTINYNET_L402_CREDENTIAL to request Mutinynet signet funds. Run `mutinynet-cli login` or use faucet.mutinynet.com to obtain a token.');
    err.code = 'FUNDED_QA_BLOCKED';
    throw err;
  }
  const res = await fetch(`${faucetUrl}/api/onchain`, {
    method: 'POST',
    headers: {
      authorization,
      'content-type': 'application/json',
      'user-agent': 'kaleidoswap-rgb-l1-funded-qa/1.0',
    },
    body: JSON.stringify({ sats: faucetSats, address }),
  });
  const body = await res.text();
  if (!res.ok) throw new Error(`Mutinynet faucet failed ${res.status}: ${body}`);
  return JSON.parse(body);
}

async function initWasm() {
  await init({ module_or_path: readFileSync(wasmPath) });
  try { rgbInit(); } catch { /* already initialized */ }
}

function walletData(role, mnemonic) {
  const net = rgbNetwork(networkName);
  const keys = mnemonic ? restoreKeys(net, mnemonic) : generateKeys(net);
  return {
    dataDir: `rgb-l1-funded-${role}-${net.toLowerCase()}`,
    bitcoinNetwork: net,
    databaseType: 'Sqlite',
    maxAllocationsPerUtxo: 5,
    mnemonic: keys.mnemonic,
    masterFingerprint: keys.masterFingerprint ?? keys.master_fingerprint,
    accountXpubVanilla: keys.accountXpubVanilla ?? keys.account_xpub_vanilla,
    accountXpubColored: keys.accountXpubColored ?? keys.account_xpub_colored,
    vanillaKeychain: null,
    supportedSchemas: ['Nia', 'Ifa'],
  };
}

async function createWallet(role, mnemonic) {
  const data = walletData(role, mnemonic);
  const wallet = WasmWallet.create ? await WasmWallet.create(JSON.stringify(data)) : new WasmWallet(JSON.stringify(data));
  return { wallet, data };
}

function loadOrCreateState() {
  mkdirSync(stateDir, { recursive: true });
  if (existsSync(statePath)) return JSON.parse(readFileSync(statePath, 'utf8'));
  const issuer = walletData('issuer');
  const receiver = walletData('receiver');
  const state = {
    warning: 'TEST-ONLY throwaway RGB-L1 funded QA mnemonics. Do not use for real funds.',
    network: networkName,
    rgbNetwork: rgbNetwork(networkName),
    indexerUrl,
    issuerMnemonic: issuer.mnemonic,
    receiverMnemonic: receiver.mnemonic,
    issuerVssStoreId: `qa-rgb-l1-issuer-${randomBytes(8).toString('hex')}`,
    receiverVssStoreId: `qa-rgb-l1-receiver-${randomBytes(8).toString('hex')}`,
    issuerVssSigningKeyHex: randomBytes(32).toString('hex'),
    receiverVssSigningKeyHex: randomBytes(32).toString('hex'),
    createdAt: new Date().toISOString(),
  };
  writeFileSync(statePath, JSON.stringify(state, null, 2));
  return state;
}

async function prepare() {
  await initWasm();
  const state = loadOrCreateState();
  const issuer = await createWallet('issuer', state.issuerMnemonic);
  const receiver = await createWallet('receiver', state.receiverMnemonic);
  const issuerAddress = issuer.wallet.getAddress();
  const receiverAddress = receiver.wallet.getAddress();
  const publicState = {
    mode: 'prepare',
    statePath,
    reportPath,
    network: networkName,
    rgbNetwork: rgbNetwork(networkName),
    indexerUrl,
    issuerAddress,
    receiverAddress,
    funding: {
      faucet: faucetUrl,
      cli: `mutinynet-cli onchain ${issuerAddress} ${faucetSats}`,
      api: `POST ${faucetUrl}/api/onchain {"sats":${faucetSats},"address":"${issuerAddress}"}`,
      requiredAuth: 'MUTINYNET_FAUCET_TOKEN=... or MUTINYNET_L402_CREDENTIAL=token:preimage',
    },
    next: 'Run MUTINYNET_FAUCET_TOKEN=... pnpm run qa:rgb-l1:funded, or pre-fund issuerAddress then run RGB_L1_SKIP_FAUCET=1 pnpm run qa:rgb-l1:funded.',
  };
  printJson(publicState);
  writeReport('PREPARED', publicState);
}

async function syncWallet(label, wallet, online) {
  if (typeof wallet.fullScan === 'function') {
    try { await wallet.fullScan(online); } catch (err) { console.warn(`[${label}] fullScan failed: ${err.message ?? err}`); }
  }
  await wallet.sync(online);
  await wallet.refresh(online, null, [], true).catch(() => undefined);
  await wallet.flush?.().catch(() => undefined);
}

async function waitForBalance(label, wallet, online, minSats, timeoutMs = 180000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    await syncWallet(label, wallet, online);
    const balance = wallet.getBtcBalance();
    const total = btcTotal(balance);
    console.log(`[${label}] BTC balance ${total} sats`);
    if (total >= minSats) return { balance, total };
    await sleep(5000);
  }
  throw new Error(`${label} did not reach ${minSats} sats before timeout`);
}


function assetSpendable(balance) {
  return asNum(balance?.spendable ?? balance?.settled ?? balance?.future ?? 0);
}

async function waitForAssetSpendable(label, wallet, online, assetId, minAmount, timeoutMs = 180000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    await syncWallet(label, wallet, online);
    const balance = wallet.getAssetBalance(assetId);
    const spendable = assetSpendable(balance);
    console.log(`[${label}] asset balance ${assetId}: ${JSON.stringify(balance, jsonReplacer)}`);
    if (spendable >= minAmount) return balance;
    await sleep(5000);
  }
  throw new Error(`${label} asset ${assetId} did not reach ${minAmount} spendable units before timeout`);
}


function configureVssIfEnabled(label, wallet, state) {
  if (!vssEnabled || typeof wallet.configureVssBackup !== 'function') return null;
  const storeId = label === 'issuer' ? state.issuerVssStoreId : state.receiverVssStoreId;
  const signingKeyHex = label === 'issuer' ? state.issuerVssSigningKeyHex : state.receiverVssSigningKeyHex;
  wallet.configureVssBackup(vssServerUrl, storeId, signingKeyHex);
  return { serverUrl: vssServerUrl, storeId };
}

async function vssBackupIfEnabled(label, wallet) {
  if (!vssEnabled || typeof wallet.vssBackup !== 'function') return { enabled: false };
  const before = typeof wallet.vssBackupInfo === 'function' ? await wallet.vssBackupInfo().catch((err) => ({ error: err.message ?? String(err) })) : null;
  const serverVersion = await wallet.vssBackup();
  const after = typeof wallet.vssBackupInfo === 'function' ? await wallet.vssBackupInfo().catch((err) => ({ error: err.message ?? String(err) })) : null;
  return { enabled: true, label, before, serverVersion, after };
}

async function restoreFromLocalBackup(label, sourceWallet, mnemonic, assetId) {
  const backupBytes = sourceWallet.backup(backupPassword);
  const restored = await createWallet(`${label}-local-restore`, mnemonic);
  restored.wallet.restoreBackup(backupBytes, backupPassword);
  await restored.wallet.flush?.().catch(() => undefined);
  return {
    bytes: backupBytes.length,
    assetBalance: restored.wallet.getAssetBalance(assetId),
  };
}

async function restoreFromVssBackup(label, mnemonic, state, assetId) {
  if (!vssEnabled) return { enabled: false };
  const restored = await createWallet(`${label}-vss-restore`, mnemonic);
  configureVssIfEnabled(label, restored.wallet, state);
  await restored.wallet.vssRestoreBackup();
  await restored.wallet.flush?.().catch(() => undefined);
  return {
    enabled: true,
    assetBalance: restored.wallet.getAssetBalance(assetId),
    info: typeof restored.wallet.vssBackupInfo === 'function' ? await restored.wallet.vssBackupInfo() : null,
  };
}

async function execute() {
  await initWasm();
  const state = loadOrCreateState();
  const issuer = await createWallet('issuer', state.issuerMnemonic);
  const receiver = await createWallet('receiver', state.receiverMnemonic);
  const issuerAddress = issuer.wallet.getAddress();
  const receiverAddress = receiver.wallet.getAddress();
  console.log(`[setup] issuer BTC address: ${issuerAddress}`);
  console.log(`[setup] receiver BTC address: ${receiverAddress}`);

  configureVssIfEnabled('issuer', issuer.wallet, state);
  configureVssIfEnabled('receiver', receiver.wallet, state);

  const issuerOnline = await issuer.wallet.goOnline(false, indexerUrl);
  const receiverOnline = await receiver.wallet.goOnline(false, indexerUrl);
  await syncWallet('issuer', issuer.wallet, issuerOnline);
  let issuerBalance = btcTotal(issuer.wallet.getBtcBalance());

  let faucetResult = null;
  if (issuerBalance < minIssuerSats && process.env.RGB_L1_SKIP_FAUCET !== '1') {
    faucetResult = await requestMutinynetFunds(issuerAddress);
    console.log(`[funding] requested ${faucetSats} sats from Mutinynet faucet: ${faucetResult.txid}`);
  }
  await waitForBalance('issuer', issuer.wallet, issuerOnline, minIssuerSats);

  console.log('[issuer] creating RGB colorable UTXOs');
  try {
    const psbt = await issuer.wallet.createUtxosBegin(issuerOnline, false, 3, null, 1n, false);
    const signed = issuer.wallet.signPsbt(psbt);
    const created = await issuer.wallet.createUtxosEnd(issuerOnline, signed, false);
    console.log(`[issuer] created RGB UTXOs: ${created}`);
    await issuer.wallet.flush?.().catch(() => undefined);
  } catch (err) {
    console.warn(`[issuer] createUtxos warning: ${err.message ?? err}`);
  }

  await syncWallet('issuer', issuer.wallet, issuerOnline);
  const ticker = `KQA${String(Date.now()).slice(-4)}`;
  const issued = issuer.wallet.issueAssetNia(ticker, 'Kaleido QA Asset', 0, [assetAmount]);
  const assetId = normalizeAssetId(issued);
  if (!assetId) throw new Error(`Could not determine issued asset id from ${JSON.stringify(issued, jsonReplacer)}`);
  console.log(`[issuer] issued ${assetAmount} units of ${ticker}: ${assetId}`);
  await issuer.wallet.flush?.().catch(() => undefined);

  const receive = receiver.wallet.witnessReceive(null, { Fungible: sendAmount }, null, transportEndpoints, 0);
  const recipientId = receive.recipientId ?? receive.recipient_id;
  console.log(`[receiver] witness receive invoice created for ${sendAmount} ${assetId}`);
  const recipientMap = {
    [assetId]: [{
      recipientId,
      recipient_id: recipientId,
      assignment: { Fungible: sendAmount },
      amount: sendAmount,
      transportEndpoints,
      transport_endpoints: transportEndpoints,
      witnessData: { amountSat: '1000', amount_sat: '1000', blinding: null },
      witness_data: { amountSat: '1000', amount_sat: '1000', blinding: null },
    }],
  };
  const sendPsbt = await issuer.wallet.sendBegin(issuerOnline, recipientMap, false, 1n, 0);
  const signedSend = issuer.wallet.signPsbt(sendPsbt);
  const sendResult = await issuer.wallet.sendEnd(issuerOnline, signedSend, false);
  console.log(`[issuer] deposit/send result: ${JSON.stringify(sendResult, jsonReplacer)}`);
  await issuer.wallet.flush?.().catch(() => undefined);

  const receiverAssetBalance = await waitForAssetSpendable('receiver', receiver.wallet, receiverOnline, assetId, withdrawAmount);

  const returnReceive = issuer.wallet.witnessReceive(null, { Fungible: withdrawAmount }, null, transportEndpoints, 0);
  const returnRecipientId = returnReceive.recipientId ?? returnReceive.recipient_id;
  const withdrawMap = {
    [assetId]: [{
      recipientId: returnRecipientId,
      recipient_id: returnRecipientId,
      assignment: { Fungible: withdrawAmount },
      amount: withdrawAmount,
      transportEndpoints,
      transport_endpoints: transportEndpoints,
      witnessData: { amountSat: '1000', amount_sat: '1000', blinding: null },
      witness_data: { amountSat: '1000', amount_sat: '1000', blinding: null },
    }],
  };
  const withdrawPsbt = await receiver.wallet.sendBegin(receiverOnline, withdrawMap, false, 1n, 0);
  const signedWithdraw = receiver.wallet.signPsbt(withdrawPsbt);
  const withdrawResult = await receiver.wallet.sendEnd(receiverOnline, signedWithdraw, false);
  console.log(`[receiver] withdraw/send-back result: ${JSON.stringify(withdrawResult, jsonReplacer)}`);
  await receiver.wallet.flush?.().catch(() => undefined);

  await syncWallet('issuer', issuer.wallet, issuerOnline);
  await syncWallet('receiver', receiver.wallet, receiverOnline);
  const issuerLocalRestore = await restoreFromLocalBackup('issuer', issuer.wallet, state.issuerMnemonic, assetId);
  const receiverLocalRestore = await restoreFromLocalBackup('receiver', receiver.wallet, state.receiverMnemonic, assetId);
  const issuerVssBackup = await vssBackupIfEnabled('issuer', issuer.wallet);
  const receiverVssBackup = await vssBackupIfEnabled('receiver', receiver.wallet);
  const issuerVssRestore = await restoreFromVssBackup('issuer', state.issuerMnemonic, state, assetId);
  const receiverVssRestore = await restoreFromVssBackup('receiver', state.receiverMnemonic, state, assetId);

  const result = {
    mode: 'execute',
    status: 'PASS',
    network: networkName,
    indexerUrl,
    issuerAddress,
    receiverAddress,
    faucetTxid: faucetResult?.txid ?? null,
    assetId,
    ticker,
    issuedAmount: assetAmount,
    depositedAmount: sendAmount,
    withdrawnAmount: withdrawAmount,
    issuerAssetBalance: issuer.wallet.getAssetBalance(assetId),
    receiverAssetBalance: receiver.wallet.getAssetBalance(assetId),
    localBackupRestore: { issuer: issuerLocalRestore, receiver: receiverLocalRestore },
    vssBackup: { issuer: issuerVssBackup, receiver: receiverVssBackup },
    vssRestore: { issuer: issuerVssRestore, receiver: receiverVssRestore },
  };
  writeReport('PASS', result);
  printJson(result);
}

function writeReport(status, data) {
  mkdirSync(stateDir, { recursive: true });
  mkdirSync(dirname(reportPath), { recursive: true });
  const body = `# RGB-L1 Funded QA Report\n\n- Status: ${status}\n- Time: ${new Date().toISOString()}\n- Network: ${networkName}\n- Indexer: ${indexerUrl}\n\n\`\`\`json\n${JSON.stringify(data, jsonReplacer, 2)}\n\`\`\`\n`;
  writeFileSync(reportPath, body);
}

try {
  if (mode === 'prepare') await prepare();
  else if (mode === 'execute') await execute();
  else {
    console.error(`Usage: node scripts/rgb-l1-funded-harness.mjs prepare|execute`);
    process.exit(64);
  }
} catch (err) {
  const status = err.code === 'FUNDED_QA_BLOCKED' ? 'BLOCKED' : 'FAIL';
  const payload = { status, error: err.message ?? String(err), stack: err.stack, statePath, reportPath };
  writeReport(status, payload);
  console.error(`[rgb-l1-funded] ${status}: ${payload.error}`);
  process.exit(status === 'BLOCKED' ? 78 : 1);
}
