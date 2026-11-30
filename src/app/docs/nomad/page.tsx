import type { Metadata } from "next";
import Link from "next/link";
import { Code, Page, Section, Step, Table } from "../ui";

export const metadata: Metadata = {
  title: "Move your agent with Nomad",
  description:
    "Take an agent from Claude Code to Codex with Nomad and keep its Autonomo setup: the MCP server, the skill and your spending limits. The wallet key is never copied.",
};

const NOMAD = "https://www.thenomad.website";
const NOMAD_GUIDE = "https://github.com/kadiri-seer/nomad/blob/main/docs/guides/autonomo-setups.md";

const SCOPE_CHECK = "claude mcp get autonomo";
const SCOPE_FIX = `claude mcp remove autonomo
claude mcp add autonomo --scope user -e AUTONOMO_WALLET_KEY=$AUTONOMO_WALLET_KEY -- npx -y autonomo-mcp`;

const PREVIEW = "npx thenomad@latest move claude-code codex --dry-run";
const PREVIEW_OUT = `Claude Code (user) → Codex CLI  (~/.codex)
Moves persona, 1 tool.
Can't move: autonomo: AUTONOMO_WALLET_KEY (kept in the report with setup steps)
Spending limits for "autonomo" on Codex: ... 0.5 dollars a day (USDG and USDC together) ...
Secrets stay behind: you will reconnect AUTONOMO_WALLET_KEY.
Files: 1 updated. A backup is taken first.`;
const MOVE = "npx thenomad@latest move claude-code codex";

const CODEX_TOML = `[mcp_servers.autonomo]
command = "npx"
args = [ "-y", "autonomo-mcp" ]
env_vars = [ "AUTONOMO_WALLET_KEY" ]

[mcp_servers.autonomo.env]
AUTONOMO_DAILY_USDG = "0.5"`;
const SET_KEY = `read -s AUTONOMO_WALLET_KEY && export AUTONOMO_WALLET_KEY
codex`;

const RESTORE = `npx thenomad@latest backups
npx thenomad@latest restore <backup-id>`;
const REMOVE = `codex mcp remove autonomo
rm -r ~/.codex/skills/autonomo`;

export default function NomadGuidePage() {
  return (
    <Page title="Move your agent with Nomad">
      <p>
        Take your agent from Claude Code to Codex and keep its Autonomo setup: the MCP server, the skill and your
        spending limits. The wallet key does not travel.
      </p>
      <p>
        <a href={NOMAD}>Nomad</a> moves an AI agent between apps: its instructions, skills and tools. It runs on your
        own computer, shows a preview before it changes anything, and takes a backup first.
      </p>
      <Table
        rows={[
          ["Made by", <>The <a href={NOMAD}>Nomad</a> team</>],
          ["Where it runs", <>On your computer, with <code>npx thenomad@latest</code>. Nothing to install</>],
          ["Tested", <>Claude Code to Codex on Linux, November 28, 2026, with Nomad 0.7.12, Claude Code 2.1.332 and Codex 0.172.0</>],
          ["Nomad's own guide", <><a href={NOMAD_GUIDE}>Autonomo setups</a>, in Nomad&apos;s repository</>],
        ]}
      />

      <Section id="moves" title="What moves, and what does not">
        <Table
          rows={[
            [<>The MCP server (<code>npx -y autonomo-mcp</code>)</>, <><b>Moves.</b> Written into Codex&apos;s <code>config.toml</code></>],
            ["Spending limits you set", <><b>Move.</b> Shown in the preview, then written with the server</>],
            ["The Autonomo skill", <><b>Moves.</b> Copied to <code>~/.codex/skills/autonomo</code></>],
            [
              <>The wallet key (<code>AUTONOMO_WALLET_KEY</code>)</>,
              <><b>Never copied.</b> Codex gets only the key&apos;s name and reads the value from its environment</>,
            ],
            ["What you spent today", <><b>Stays.</b> It is counted on the computer, not in the agent</>],
          ]}
        />
      </Section>

      <Section id="before" title="Before you start">
        <ul className="list-disc space-y-2 pl-5">
          <li>Node.js 20 or newer.</li>
          <li>
            Claude Code with Autonomo already set up, and Codex installed. If Autonomo isn&apos;t set up yet, start
            with <Link href="/docs/agents">the agents guide</Link>.
          </li>
          <li>A wallet made only for the agent, holding only what it may spend.</li>
        </ul>
        <h3 className="pt-2 font-medium">Save the server for every project first</h3>
        <p>
          Nomad moves a server only when Claude Code has it saved for every project (user scope). A plain{" "}
          <code>claude mcp add</code> saves it for the current folder only, and the move then leaves it behind without
          saying so. Check how yours is saved:
        </p>
        <Code code={SCOPE_CHECK} lang="bash" />
        <p>
          If it says <code>Scope: Local</code>, add it again at user scope. Add your limits to the second line if you
          set any, for example <code>-e AUTONOMO_DAILY_USDG=0.5</code>.
        </p>
        <Code code={SCOPE_FIX} lang="bash" />
      </Section>

      <Section id="move" title="Move from Claude Code to Codex">
        <Step n={1} title="Preview the move">
          <p>Nothing is written.</p>
          <Code code={PREVIEW} lang="bash" />
          <p>The lines to look for:</p>
          <Code code={PREVIEW_OUT} lang="text" />
          <ul className="list-disc space-y-2 pl-5">
            <li>
              <b>A tool is counted.</b> If the preview counts no tool, the server is saved at local scope. See the
              section above.
            </li>
            <li>
              <b>The key stays behind.</b> It is named, never shown.
            </li>
            <li>
              <b>Your limits are listed</b>, with the defaults for the ones you didn&apos;t set. Nomad 0.7.12 prints an
              older default of 0.05 dollars a call. The defaults today are 0.5 dollars a call and 5 dollars a day.
            </li>
          </ul>
          <p>
            The preview also warns that the first payment in $AUTONOMO approves Permit2 for an unlimited amount. That
            is correct. Keep only a little $AUTONOMO in the wallet, or set <code>AUTONOMO_PAY_WITH=usdg</code>.
          </p>
        </Step>
        <Step n={2} title="Move">
          <Code code={MOVE} lang="bash" />
          <p>Claude Code is not changed. Your old setup keeps working.</p>
        </Step>
        <Step n={3} title="Give Codex the wallet key">
          <p>
            The key did not move. Codex&apos;s <code>~/.codex/config.toml</code> now holds only its name:
          </p>
          <Code code={CODEX_TOML} lang="toml" />
          <p>
            Codex reads the value from the environment it starts in. Set it in the terminal yourself, then start
            Codex from that terminal:
          </p>
          <Code code={SET_KEY} lang="bash" />
          <p>
            The first line waits without showing anything. Paste the key and press Enter. Don&apos;t paste the key into
            the chat, and don&apos;t ask the agent to set it.
          </p>
        </Step>
        <Step n={4} title="Check that it works">
          <p>
            Run <code>codex mcp list</code>. It should show <code>autonomo</code> as enabled. Then ask in Codex:{" "}
            <i>&ldquo;Use the autonomo tools to check the gas price on Robinhood Chain.&rdquo;</i>
          </p>
          <p>
            The agent finds the API, checks the price (0.005 USDG) and makes the call. Codex asks you to approve the
            paying tool before it runs.
          </p>
        </Step>
      </Section>

      <Section id="skill" title="If you moved the skill">
        <p>
          <Link href="/docs/agents#skill">The skill</Link> runs <code>npx -y autonomo-sdk</code> from Codex&apos;s shell.
          After a move that shell has no network access, so the first command fails, and Codex then asks to run it
          with network access. Approve it and the skill works.
        </p>
        <p>
          Codex asks again for each different command, so a paid call needs its own approval after the price check.
          The MCP server is not affected by this.
        </p>
      </Section>

      <Section id="undo" title="Undo">
        <p>Nomad lists its backups and restores one:</p>
        <Code code={RESTORE} lang="bash" />
        <p>
          In our test this changed nothing. Codex had no settings before the move, and Codex edits its own{" "}
          <code>config.toml</code> during normal use, so Nomad left the file in place. To remove Autonomo from Codex
          by hand:
        </p>
        <Code code={REMOVE} lang="bash" />
        <p>
          Nomad also writes the agent&apos;s instructions into its own marked section of <code>~/.codex/AGENTS.md</code>.
          Delete that section if you want those gone too.
        </p>
      </Section>

      <Section id="limits" title="Limits after a move">
        <ul className="list-disc space-y-2 pl-5">
          <li>
            <b>The daily budget is counted per computer, not per app.</b> The MCP server keeps today&apos;s spending in{" "}
            <code>~/.autonomo-mcp/spend.json</code>. Claude Code and Codex on the same computer draw on the same daily
            budget. On a second computer the count starts at zero. The wallet&apos;s balance is the limit that always
            holds, so keep it small.
          </li>
          <li>
            <b>The skill counts separately.</b> It uses <Link href="/docs/cli">the command line</Link>, which keeps its
            own count and its own limits (0.5 dollars a call and 5 dollars a day unless you pass <code>--max</code>{" "}
            and <code>--daily</code>). The MCP server&apos;s limits do not apply to it.
          </li>
        </ul>
      </Section>

      <Section id="know" title="Good to know">
        <ul className="list-disc space-y-2 pl-5">
          <li>A move changes where the agent runs, not what it may spend. Read the limits in the preview each time.</li>
          <li>
            This guide covers the one move we tested. Nomad supports other apps, and Windows and Mac, but we
            haven&apos;t run those.
          </li>
          <li>Questions about a move go to the Nomad team. Questions about a payment come to us.</li>
        </ul>
      </Section>
    </Page>
  );
}
