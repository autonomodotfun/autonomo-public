// Chainlink's feeds for Robinhood's Stock Tokens, by token address (never by symbol: symbols are copied). From Chainlink's
// directory for Robinhood Chain (reference-data-directory.vercel.app/feeds-robinhood-mainnet.json), read Dec 2, 2026. Each
// feed was then read on chain that day: 8 decimals, and a price within 0.6% of Robinhood's own quote for that token. A
// new feed must be added here: 35 of the 205 Stock Tokens had one. Four also have a 24/7 feed, used while the 24/5 one
// rests. A feed's price is the token's: share price x multiplier (checked on SNDK, whose multiplier is 8, 24/7 feed too).

const row = (feed, feed247 = null) => ({ feed, feed247 });
export const FEED_DEVIATION_PCT = 0.5; // a feed moves when its price has moved this much...
export const FEED_HEARTBEAT_SEC = 86_400; // ...or after this long, while its market is open

export const STOCK_FEEDS = {
  "0xaf3d76f1834a1d425780943c99ea8a608f8a93f9": row("0x6b22a786baa607d76728168703a39ea9c99f2cd0"), // AAPL
  "0x86923f96303d656e4aa86d9d42d1e57ad2023fdc": row("0x943a29e7ae51a4798823ca9eed2ed533b2a22c72"), // AMD
  "0x12f190a9f9d7d37a250758b26824b97ce941bf54": row("0xd5a1508ced74c084ebf3cbe853e2c968fb2a651c"), // AMZN
  "0x47f93d52cbec7c6d2cfc080e154002370a60daea": row("0xb4106147e8cce40b7d46124090d373a71b70f87d"), // ASML
  "0xad25ac6c84d497db898fa1e8387bf6af3532a1c4": row("0x62cc8f9b5f56a33c9c8a60c8b92779f523c4e984"), // BABA
  "0xcbb95bbf36099d34da091dc6fa6f49efa257cee3": row("0x810c12d3a554bc47fd39597fe3b3aac4941f50ef"), // CLSK
  "0x6330d8c3178a418788df01a47479c0ce7ccf450b": row("0xa3a468a452940b7d6b69991207b508c609a98ef2"), // COIN
  "0xdf0992e440dd0be65bd8439b609d6d4366bf1cb5": row("0x6652edf64ba3731c4f2d3ce821a0fb1f1f6b482a"), // CRCL
  "0x5f10a1c971b69e47e059e1dc91901b59b3fb49c3": row("0xe1b3aabcafad1c94708dc1367dcff8aa4407487c"), // CRWV
  "0x941ae714ec6d8130c7b75d67160ca08f1e7d11dd": row("0x1c6c8cadbe02e19129c39ddb92281ce4c0bf206b"), // DELL
  "0x7f0abef0c07280f82c6a08ead09ded6bae2c13fc": row("0xefdf54610b62a7753ec30bdc380847c12d32e1d1"), // EWY
  "0x1b0e319c6a659f002271b69db8a7df2f911c153e": row("0x27c71df6a64fb476468edf256cf72c038bab5b67"), // GME
  "0x2e0847e8910a9732eb3fb1bb4b70a580adad4fe3": row("0xf6f373a037c30f0e5010d854385ca89185ae638b", "0x53e040d2c8c9278cbc4b702328ac652068a0e063"), // GOOGL
  "0xc72b96e0e48ecd4dc75e1e45396e26300bc39681": row("0x3f390c5c24628ac7c489515402235fead71d1913"), // INTC
  "0x558378e000d634a36593e338ebacdd6207640efe": row("0x22efec4919baf55f360e0edee4abeb26de4971eb"), // IONQ
  "0xc0d6457c16cc70d6790dd43521c899c87ce02f35": row("0x7c38c00c30bee9378381e7b6135d7283356d71b1"), // META
  "0xe93237c50d904957cf27e7b1133b510c669c2e74": row("0x45c3c877c15e6ba2ebb19ea114ea508d14c1af2e"), // MSFT
  "0xec262a75e413fafd0df80480274532c79d42da09": row("0x396118bdfb181e6240e74d243f266b061c0edc3d"), // MSTR
  "0xff080c8ce2e5feadaca0da81314ae59d232d4afd": row("0x425eefdcf05ed6526c3ce61af99429a228a6d596"), // MU
  "0x9d9c6684f596f66a64c030b93a886d51fd4d7931": row("0xe1d87b116ba0fe898998f1d140339d1fa1e09705"), // NBIS
  "0xd0601ce157db5bdc3162bbac2a2c8af5320d9eec": row("0x379ec4f7c378f34a1b47e4f3cbebcbac3e8e9f15", "0x321a36e441dfbada01aa6f9884f14a344e133d1f"), // NVDA
  "0xb0992820e760d836549ba69bc7598b4af75dee03": row("0x0e6a64a2b58a6693a531e6c555f3a5d042eea844"), // ORCL
  "0x894e1ec2d74ffe5aef8dc8a9e84686accb964f2a": row("0x820abedff239034956b7a9d2f0a331f9f075eb4c"), // PLTR
  "0xd5f3879160bc7c32ebb4dc785f8a4f505888de68": row("0x80901d846d5d7b030f26b480776ee3b29374c2ae"), // QQQ
  "0x284358abc07f9359f19f4b5b4ac91901be2597ba": row("0x2a045cf1c49c61c166c036d2f06fa2d2d984f765"), // RGTI
  "0x3b14c39e89d60d627b42a1a4ca45b5bb45fc12e2": row("0x045477bf65aef6f4f2386ad0164579e48381cc74"), // RKLB
  "0x92fd66527192e3e61d4ddd13322aa222de86f9b5": row("0xa0df4ee0fff975306345875e3548fcc519577a11"), // SGOV
  "0x411efb0e7f985935daec3d4c3ebaea0d0ad7d89f": row("0x209b73908e92ae021826ed79609845451ecba2ce"), // SLV
  "0xb90a19ff0af67f7779aff50a882a9cff42446400": row("0xfb133fa4b7b385802b693a293606682df47109a3", "0x7fa2c251b345b8492c039a59a42b38603a05ed9b"), // SNDK
  "0x4a0e65a3eccec6dbe60ae065f2e7bb85fae35eea": row("0xb265810950ba6c5c0ff821c9963014a56fd8bffb"), // SPCX
  "0x117cc2133c37b721f49de2a7a74833232b3b4c0c": row("0x319724394d3a0e3669269846abe664cd621f9f6a"), // SPY
  "0x322f0929c4625ed5bad873c95208d54e1c003b2d": row("0x4a1166a659a55625345e9515b32adecea5547c38", "0x39edf5ef54150a30d2c4f1b982fbb8f93050bc37"), // TSLA
  "0x58ffe4a942d3885baa22d7520691f611ef09e7aa": row("0x874cf94aa8ec88fd9560094dd065f2fb3e41fc2f"), // TSM
  "0xd917b029c761d264c6a312bbbcda868658ef86a6": row("0xa994d3684e8400a6c8078226925779fdee682dd9"), // USAR
  "0xa30fa36db767ad9ed3f7a60fc79526fb4d56d344": row("0x75a9c76ef439e2c7c2e5a34ab105ecfe3766431c"), // USO
};
