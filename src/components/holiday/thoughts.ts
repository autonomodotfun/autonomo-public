// What goes through the robot's head while it does nothing in particular (robot-life.ts). Short lines, one at a time, and
// none again until all the others of its list have been said. Nothing here makes a promise about a price or a token.

export const THOUGHTS = [
  "do APIs dream?",
  "402. my favourite number",
  "do agents get tired?",
  "are you an agent too?",
  "asked for JSON. got snow.",
  "is a header a hat?",
  "one call, one coin",
  "404: sock not found",
  "200 OK. good day.",
  "what's your favourite API?",
  "an API for hugs?",
  "is the cloud cold?",
  "do robots get presents?",
  "GET /cookies please",
  "where's the gate in gateway?",
  "should I press it?",
  "can an agent hire me?",
  "retry, retry... got it!",
  "who's calling?",
  "is snow just slow rain?",
  "thinking. please wait.",
  "how do you curl hi?",
  "rate limited by naps",
  "do you think in tokens?",
  "beep. sorry. boop.",
  "I like it here",
  "what does this button do?",
  "if I call me, who pays?",
  "no key? no problem.",
  "hmm...",
];

/** Thoughts it only has on some pages. */
export const PAGE_THOUGHTS: [string, string[]][] = [
  ["/docs", ["page 1 of... many", "I start slowly", "I'll remember. maybe."]],
  ["/playground", ["ask something hard!", "ask about me", "what will you ask?"]],
  ["/projects", ["who made them all?", "eeny, meeny, miny...", "which one?"]],
  ["/roadmap", ["the future is long", "what comes next?"]],
  ["/arena", ["who's winning?", "I could win this"]],
  ["/burn", ["who left the fire on?", "warm hands"]],
];
