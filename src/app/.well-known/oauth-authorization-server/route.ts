import { authorizationServer, issuer } from "@/lib/connect/connect-rules";
import { answer, connectOn, off, preflight } from "@/lib/connect/http";

// Where an app registers, sends the user and gets its tokens (RFC 8414).
export const dynamic = "force-dynamic";
export const GET = () => (connectOn() ? answer(authorizationServer(issuer())) : off());
export { preflight as OPTIONS };
