// One payment pays for one call. While a call is running, another with the same payment is turned away. Once the first
// is over, the payment can be sent again, which a caller does when the API failed and nothing was charged. One that was
// charged is refused when it's checked (payments.ts). Kept per server, so it costs no read.

const running = new Set<string>();

/** Who signed a payment and its number, which no two payments share. Null for anything that isn't a payment. */
export function paymentKey(header: string | null): string | null {
  if (!header) return null;
  try {
    const { payload } = JSON.parse(Buffer.from(header, "base64").toString("utf8"));
    const auth = payload?.authorization ?? payload?.permit2Authorization;
    // The same number can be written in several ways, such as in hex or with zeros in front.
    return typeof auth?.from === "string" && typeof auth.nonce === "string" && auth.nonce.trim() ? `${auth.from.toLowerCase()}:${BigInt(auth.nonce)}` : null;
  } catch {
    return null;
  }
}

/** Takes a request's payment for one call. Call what it returns when the call is over. Null while another call has it. */
export function takePayment(headers: Headers): (() => void) | null {
  const key = paymentKey(headers.get("payment-signature") ?? headers.get("x-payment"));
  if (!key) return () => {};
  if (running.has(key)) return null;
  running.add(key);
  return () => void running.delete(key);
}

/** The answer to a call whose payment another one has. */
export function paymentTaken() {
  return Response.json(
    { error: "payment_in_use", message: "Another call with this same payment is still running. Wait for its answer, or sign a new payment." },
    { status: 409, headers: { "Retry-After": "5" } },
  );
}
