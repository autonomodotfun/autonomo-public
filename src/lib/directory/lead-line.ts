// Which of an API's paid addresses speaks for it in the directory. Many services sell a cheap address that only tests a
// payment (a ping, a health check), signs in or charges a fee, and agents pay that one the most. Such an address says nothing
// about what the service does, so it is never the one a card describes, and its payers don't count for the ranking.
//
// The patterns are run by Postgres (`~*`) and by the test beside this file, so they only use what both understand.

/** The end of an address that only tests a payment: /v1/ping, /healthz, /x402-trial. */
export const TEST_URL = "/(x402-)?(ping|pong|healthz?|cheap-health|health-?check|heartbeat|liveness|payment-test|test-payment|trial)/?([?#].*)?$";

/** How the text of a test, a fee, a sign-in or an address on its way out starts: "Health check ping", "Paid liveness
 * probe", "Pay the send-token execution fee", "Deprecated Bazaar listing". */
export const TEST_TEXT = [
  "^((a|an|the|paid|low-cost|cheap|cheapest|simple|basic|free|service|server|gateway|api|x402) )*(ping|pong|heartbeat)([^a-z]|$)",
  "^((a|an|the|paid|low-cost|cheap|cheapest|simple|basic|free|service|server|gateway|api|x402) )*(health|liveness)( and payment-path)?[ -]?(probe|check|ping|endpoint)([^a-z]|$)",
  "^paid get [^ ]*/ping([^a-z]|$)",
  "^pay (the|a|an) .{0,60}fee([^a-z]|$)",
  "^verify (an|your|that an) agent( wallet)? can (complete|make|pay)",
  "^payment (receipt|quote) with",
  "^service status and payment",
  "^current server time",
  "^(the )?cheapest way to test",
  "^get an? .{0,20}token for (authenticating|direct upload)",
  "^deprecated",
].join("|");

/** Whether a paid address only tests a payment or charges a fee. */
export const isTestLine = (url: string, text: string): boolean => new RegExp(TEST_URL, "i").test(url) || new RegExp(TEST_TEXT, "i").test(text);

/** Below this many wallets a service is ranked as it is: the rule only matters near the top, and checking every one of
 * thousands of services for it would be slow. */
export const RANK_CHECK_FROM = 5;
