// A Playground question as the user pastes it into their own AI app (src/app/playground/ask-in-app.tsx).

const ADDRESS = /0x[0-9a-fA-F]{40}(?![0-9a-fA-F])/;

/**
 * The question at `i`, naming Autonomo so the app uses it. A follow-up such as "and who holds it?" says nothing on its
 * own: when it has no address, the last one asked about before it goes in front.
 */
export function questionForApp(questions: readonly string[], i: number): string {
  const question = (questions[i] ?? "").trim();
  if (/0x[0-9a-fA-F]{40}/.test(question)) return `Use Autonomo: ${question}`;
  for (let j = i - 1; j >= 0; j--) {
    const before = ADDRESS.exec(questions[j])?.[0];
    if (before) return `Use Autonomo, about ${before}: ${question}`;
  }
  return `Use Autonomo: ${question}`;
}

export const reportForApp = (token: string) => `Use Autonomo: get the Token Report of ${token} on Robinhood Chain and tell me what stands out.`;
