/**
 * The signet maker's published v2 pair tables, as fetched from
 * https://maker.signet.kaleidoswap.com/v2/swap/{submarine,reverse} on
 * 2026-10-21, with pair ids in the canonical `FROM@NETWORK/TO@NETWORK` form. Pair ids, limits, fees and asset ids are the maker's own.
 */
export const SIGNET_SUBMARINE_PAIRS = {
  BTC: {
    BTC: {
      pairId: "BTC@L1/BTC@LN",
      hash: "3edc993725976d846e5d7c82a68dbbd0bfde0a3077137c2202a176cffc97b4f1",
      rate: 1.0,
      limits: {
        minimal: 10000,
        maximal: 941689,
        maximalZeroConf: 0,
      },
      fees: {
        percentage: 0.5,
        minerFees: 180,
      },
    },
  },
  "L-BTC": {
    BTC: {
      pairId: "L-BTC@LIQUID/BTC@LN",
      hash: "174292d7007d297705b04d212d0c2bd955829819f028557486b981811949b4a9",
      rate: 1.0,
      limits: {
        minimal: 50000,
        maximal: 942513,
        maximalZeroConf: 0,
      },
      fees: {
        percentage: 0.5,
        minerFees: 1000,
      },
      fromAssetId: "144c654344aa716d6f3abcc1ca90e5641e4e2a7f633bc09fe3baf64585819a49",
      feeAssetId: "144c654344aa716d6f3abcc1ca90e5641e4e2a7f633bc09fe3baf64585819a49",
    },
  },
  "L-USDT": {
    BTC: {
      pairId: "L-USDT@LIQUID/BTC@LN",
      hash: "7e93a424ce63e5c8844f4b1614a22e4f4f7541bc4bd1a974c7a7f77d0cc415b3",
      rate: 1.1964653887213838e-5,
      limits: {
        minimal: 1000000000,
        maximal: 78774781861,
        maximalZeroConf: 0,
      },
      fees: {
        percentage: 0.5,
        minerFees: 1000,
      },
      fromAssetId: "5a061a1c68cb9f18c945d9d8cf24f5b9e1360fad120614eb6633113a04e22c1d",
      feeAssetId: "144c654344aa716d6f3abcc1ca90e5641e4e2a7f633bc09fe3baf64585819a49",
    },
  },
  ARKD: {
    BTC: {
      pairId: "BTC@ARKD/BTC@LN",
      hash: "c5eade613267ce8080ead70c81be9f2383d9018ca2290fa3e5ee5f49d4ed3e74",
      rate: 1.0,
      limits: {
        minimal: 10000,
        maximal: 946263,
        maximalZeroConf: 0,
      },
      fees: {
        percentage: 1.0,
        minerFees: 0,
      },
    },
  },
  "USDT-RGB": {
    BTC: {
      pairId: "USDT-RGB@L1/BTC@LN",
      hash: "7e93a424ce63e5c8844f4b1614a22e4f4f7541bc4bd1a974c7a7f77d0cc415b3",
      rate: 0.0011964653887213837,
      limits: {
        minimal: 10000000,
        maximal: 787747818,
        maximalZeroConf: 0,
      },
      fees: {
        percentage: 0.5,
        minerFees: 1000,
      },
    },
  },
};

export const SIGNET_REVERSE_PAIRS = {
  BTC: {
    ARKD: {
      pairId: "BTC@LN/BTC@ARKD",
      hash: "c5eade613267ce8080ead70c81be9f2383d9018ca2290fa3e5ee5f49d4ed3e74",
      rate: 1.0,
      limits: {
        minimal: 10000,
        maximal: 1384539,
      },
      fees: {
        percentage: 1.0,
        minerFees: {
          lockup: 0,
          claim: 0,
        },
      },
    },
    "L-BTC": {
      pairId: "BTC@LN/L-BTC@LIQUID",
      hash: "174292d7007d297705b04d212d0c2bd955829819f028557486b981811949b4a9",
      rate: 1.0,
      limits: {
        minimal: 50000,
        maximal: 109890,
      },
      fees: {
        percentage: 0.5,
        minerFees: {
          lockup: 900,
          claim: 100,
        },
      },
      toAssetId: "144c654344aa716d6f3abcc1ca90e5641e4e2a7f633bc09fe3baf64585819a49",
      feeAssetId: "144c654344aa716d6f3abcc1ca90e5641e4e2a7f633bc09fe3baf64585819a49",
    },
    "L-USDT": {
      pairId: "BTC@LN/L-USDT@LIQUID",
      hash: "2cdf345890e93ad25dec153b10e5ba51dbc01141daab91a0e634b4698e107046",
      rate: 82745.394,
      limits: {
        minimal: 50000,
        maximal: 30452624,
      },
      fees: {
        percentage: 0.5,
        minerFees: {
          lockup: 900,
          claim: 100,
        },
      },
      toAssetId: "5a061a1c68cb9f18c945d9d8cf24f5b9e1360fad120614eb6633113a04e22c1d",
      feeAssetId: "144c654344aa716d6f3abcc1ca90e5641e4e2a7f633bc09fe3baf64585819a49",
    },
    "USDT-RGB": {
      pairId: "BTC@LN/USDT-RGB@L1",
      hash: "2cdf345890e93ad25dec153b10e5ba51dbc01141daab91a0e634b4698e107046",
      rate: 827.45394,
      limits: {
        minimal: 50000,
        maximal: 30193465,
      },
      fees: {
        percentage: 0.5,
        minerFees: {
          lockup: 2549186,
          claim: 200,
        },
      },
    },
  },
  "L-BTC": {},
  "L-USDT": {},
  ARKD: {},
};
