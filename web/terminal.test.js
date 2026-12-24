// Copyright 2026 Google LLC
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

// Unit tests for web/terminal.js's client-side slash registry.
//
// The rest of terminal.js is a renderer bound to a live SSE stream and
// belongs to the smoke suite; this covers the one part that is a
// decision rather than a drawing — which commands exist, which of them
// this backend can serve, and who answers a given name. #45's whole
// content is that those three questions have one answer each, so they
// are worth asserting somewhere faster than Playwright.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const load = (rel) => new Function('window', readFileSync(join(here, rel), 'utf8'))(globalThis);

// A client that records calls and answers with fixed payloads. The
// terminal only ever reaches the network through this object, so
// stubbing it is enough to run every built-in end to end.
function stubClient() {
  const calls = [];
  // The ACL is stored rather than fixed, because the endpoint's own
  // contract is that a PATCH echoes what was STORED — a stub that
  // answered with the request body would let a command that renders
  // its own optimism pass.
  const acl = { owner: 'alice@example.com', viewers: ['bob@example.com'], contributors: [] };
  const record =
    (name, value) =>
    async (...args) => {
      calls.push({ name, args });
      if (typeof value === 'function') return value(...args);
      return value;
    };
  return {
    calls,
    endpoint: '/',
    listTools: record('listTools', [
      { name: 'fs_read', source: 'builtin', description: 'Read files', gate_state: 'allowed' },
      { name: 'gh_pr_view', source: 'mcp', server: 'github', description: 'Show a PR' },
    ]),
    // Two rows, one with a `tools` grant and one without, because the
    // missing key is the case #768 is about: it means unknown, and a
    // catalog where every row had one would let a renderer that prints
    // "no tools" for a blank pass.
    listConfiguredSubagents: record('listConfiguredSubagents', [
      {
        name: 'researcher',
        description: 'Research',
        model: 'm-1',
        modes: ['sync', 'async'],
        tools: [{ name: 'fs_read', source: 'builtin', description: 'Read files' }],
      },
      { name: 'implementer', description: 'Write code', modes: ['async'] },
    ]),
    stopSubagent: record('stopSubagent', (name) => ({
      session: 's1',
      agent: name,
      stopped: true,
      status: 'stopped',
    })),
    // The approval log, with both attribution cases on it.
    getPerms: record('getPerms', {
      mode: 'ask',
      allow: ['fs_read'],
      deny: [],
      approvals: [
        {
          tool: 'bash_exec',
          key: 'git push',
          decision: 'allow-session-tool',
          by: 'ada@example.com',
          at: '2026-09-17T10:00:00Z',
        },
        { tool: 'fs_write', decision: 'allow-once', at: '2026-09-17T10:05:00Z' },
      ],
    }),
    listSessions: record('listSessions', [
      { id: 's1', app: 'demo', status: 'active', lastTouchedAt: '2026-09-01T10:00:00Z', title: '' },
      {
        id: 's2',
        app: 'demo',
        status: 'idle',
        lastTouchedAt: '2026-09-02T10:00:00Z',
        title: 'Later one',
      },
    ]),
    getGuardrails: record('getGuardrails', {
      watchdog: { mode: 'warn', tripped: false },
      cost_ceiling: { session_cost_usd: 0.02, max_session_usd: 10, tripped: false },
      halted: false,
    }),
    resetGuardrails: record('resetGuardrails', { ok: true, reset: ['watchdog'] }),
    // The live roster (v0.7 #138). Empty by default, as a fresh session's
    // is; a test that wants subagents overwrites the method.
    listAgents: record('listAgents', []),
    getUsage: record('getUsage', { overall: { turns: 1 } }),
    whoami: record('whoami', { identity: 'alice@example.com' }),
    // The hold's two routes, plus the poll the banner reads
    // turn_in_flight from. Defaults are the ordinary answers; a test
    // that cares about a different one overwrites the method.
    // PauseResponse's keys are the prefixed ones — paused_since and
    // pause_reason, not since and reason. Spelled correctly here so a
    // consumer that reads the frame's names instead fails a test rather
    // than quietly rendering undefined.
    pause: record('pause', (reason) => ({
      session: 's1',
      paused: true,
      transitioned: true,
      state: 'paused',
      pause_reason: reason || 'operator hold',
      paused_since: '2026-09-17T12:00:00Z',
    })),
    resume: record('resume', (mode) => ({
      session: 's1',
      resumed: true,
      mode: mode || 'continue',
      state: 'running',
    })),
    getStatus: record('getStatus', { state: 'paused', turn_in_flight: false }),
    // STOP's wire call. `paused: false` is the normal answer, because
    // the browser asks for hold:false — a cancel, not a park (#73). The
    // stub says so explicitly rather than omitting the key, since the
    // one branch worth having is the one where the backend parks anyway.
    interrupt: record('interrupt', { interrupted: true, paused: false }),
    // The 1.10.0 ACL. Both lists are always present on the wire, so
    // they are always present here.
    acl,
    getACL: record('getACL', () => ({
      owner: acl.owner,
      viewers: acl.viewers.slice(),
      contributors: acl.contributors.slice(),
    })),
    patchACL: record('patchACL', (patch) => {
      // Absent means leave alone, which is the half of PATCH a PUT
      // would lose — modelled here so a caller that sends a list it
      // did not touch is not silently indistinguishable.
      if (patch && Array.isArray(patch.viewers)) acl.viewers = patch.viewers.slice();
      if (patch && Array.isArray(patch.contributors)) acl.contributors = patch.contributors.slice();
      return {
        owner: acl.owner,
        viewers: acl.viewers.slice(),
        contributors: acl.contributors.slice(),
      };
    }),
    protocolAtLeast: () => true,
    _post: record('_post', { _render: 'text', body: 'ok' }),
    disconnect() {},
  };
}

// One turn of the event loop, for the paths that fire a request and
// redraw when it lands (refreshTurnInFlight).
const flush = () => new Promise((r) => setTimeout(r, 0));

// The version the mock speaks, and the one the version-gated rows in
// the table are written against. A test that wants an older backend
// passes `protocol` — that is the whole difference between a daemon
// with the 1.10.0 ACL routes and one without.
const WIRE_VERSION = '1.12.0';

function mount({ features, slashCommands, commands, protocol } = {}) {
  const client = stubClient();
  globalThis.AttachClient = function (opts) {
    // Keep the frame sink the terminal handed us, so a test can push a
    // `pause` or `status-update` frame the way a live stream would.
    client.feed = opts.onEvent;
    // And the connection callback, which is the real stream's way of
    // saying "attached" — the one thing that starts the status poll.
    // mount() sets the store directly instead, so a test that does not
    // ask for the poll does not get one.
    client.conn = opts.onConnectionState;
    return client;
  };
  const term = globalThis.MastTerminal.create({
    endpoint: '/',
    sessionId: 's1',
    commands: commands,
  });
  document.body.appendChild(term.el);
  term.connection.setState('connected');
  term.session.setCapabilities({
    protocol_version: protocol === undefined ? WIRE_VERSION : protocol,
    features: features,
    slash_commands: slashCommands || [],
  });
  return {
    term,
    client,
    text: () => term.out.textContent,
    hold: () => term.el.querySelector('.term-hold'),
  };
}

// #108 — "delivered, with a warning". core-agent#1154 keeps a subagent's
// result when its run fails after return_result, and says so in
// `run_error`. The four cases #108 asks for, plus the unparseable one.
describe('toolOutcome', () => {
  beforeEach(() => {
    load('terminal.js');
  });
  const outcome = (err, json) => globalThis.MastTerminal.toolOutcome(err, json);

  it('a plain result is used, with no warning', () => {
    expect(outcome('', '{"output":"x"}')).toEqual({ failed: false, warning: '' });
  });

  it('a run_error keeps the result used and names what went wrong', () => {
    expect(outcome('', '{"output":"x","run_error":"429"}')).toEqual({
      failed: false,
      warning: '429',
    });
  });

  // A real tool error still wins: that call failed.
  it('a tool error is a failure, whatever the result says', () => {
    expect(outcome('boom', '{"output":"x","run_error":"429"}')).toEqual({
      failed: true,
      warning: '',
    });
  });

  it('an empty run_error is no warning', () => {
    expect(outcome('', '{"output":"x","run_error":""}')).toEqual({ failed: false, warning: '' });
  });

  it('an unparseable result is simply not a warning', () => {
    expect(outcome('', 'not json')).toEqual({ failed: false, warning: '' });
  });

  it('collapses whitespace and caps a long warning to one line', () => {
    const w = outcome(
      '',
      JSON.stringify({ run_error: 'line one\n  line   two ' + 'x'.repeat(300) })
    ).warning;
    expect(w.startsWith('line one line two ')).toBe(true);
    expect(w.length).toBe(160);
    expect(w.endsWith('…')).toBe(true);
  });
});

describe('MastTerminal built-ins', () => {
  beforeEach(() => {
    document.body.replaceChildren();
    load('attach-core/protocol.js');
    load('attach-core/replay.js');
    load('state/subscriptions.js');
    load('state/session.js');
    load('state/connection.js');
    load('slash-render.js');
    load('terminal.js');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('/help and dispatch read the same table', () => {
    it('lists every built-in when the backend gates nothing', async () => {
      const { term, text } = mount({ features: { guardrails: true } });
      await term.submit('/help');
      for (const name of [
        '/help',
        '/clear',
        '/export',
        '/tools',
        '/mcp',
        '/subagents',
        '/perms',
        '/specialists',
        '/sessions',
        '/guardrails',
        '/model',
        '/usage',
        '/whoami',
      ]) {
        expect(text()).toContain(name);
      }
      expect(text()).not.toContain('Not supported by this backend');
    });

    // A real two-column table, not padEnd() text: a long description
    // used to wrap back to the left edge under the names. Each command
    // is a usage cell and a description cell, so the browser can wrap
    // the second inside its own column.
    it('lays /help out as usage and description cells', async () => {
      const { term } = mount({ features: { guardrails: true } });
      await term.submit('/help');
      const table = term.out.querySelector('.message.system:last-child .help-table');
      expect(table).not.toBeNull();
      const usages = [...table.querySelectorAll('.help-usage')].map((el) => el.textContent);
      const descs = table.querySelectorAll('.help-desc');
      expect(usages.length).toBe(descs.length);
      expect(usages).toContain('/help');
      // Usage text with angle brackets is text, not markup.
      const share = [...table.querySelectorAll('.help-usage')].find((el) =>
        el.textContent.startsWith('/share')
      );
      expect(share.textContent).toContain('<identity>');
      expect(share.querySelector('identity')).toBeNull();
    });

    // §2.1's additive rule: silence is consent. A 2026-02 backend that
    // has never heard of the flag keeps the command.
    it('treats an absent features map, and an absent key, as on', async () => {
      const { term, text } = mount({ features: undefined });
      await term.submit('/help');
      expect(text()).toContain('/mcp');
      expect(text()).not.toContain('Not supported by this backend');

      const second = mount({ features: { pause: true } });
      await second.term.submit('/help');
      expect(second.text()).toContain('/guardrails');
    });

    it('drops a gated-off command from /help and names it in the footer', async () => {
      const { term, text } = mount({ features: { mcp: false, specialists: false } });
      await term.submit('/help');
      expect(text()).not.toContain('MCP servers and what each contributes');
      expect(text()).toContain('Not supported by this backend: /mcp, /specialists');
    });

    // The pair that makes this #45 and not a cosmetic change: the same
    // available() call decides both, so a command cannot be listed and
    // then refuse (core-tui#275/#276).
    it('refuses a gated-off command by name, without calling the backend', async () => {
      const { term, client, text } = mount({ features: { mcp: false } });
      await term.submit('/mcp');
      expect(text()).toContain('/mcp is not supported by this backend.');
      expect(text()).not.toContain('Unknown command');
      expect(client.calls).toEqual([]);
    });

    it('still reports an unknown name as unknown', async () => {
      const { term, text } = mount({ features: {} });
      await term.submit('/nope');
      expect(text()).toContain('Unknown command: /nope');
    });
  });

  describe('precedence and case', () => {
    it('shadows an advertised name that collides with a built-in', async () => {
      const { term, client, text } = mount({ features: {}, slashCommands: ['tools'] });
      await term.submit('/tools');
      expect(client.calls.map((c) => c.name)).toEqual(['listTools']);
      expect(text()).toContain('Tools (2)');
    });

    // Built-ins are ours to spell; an advertised name is the agent's and
    // is matched exactly, so /Compact is never posted to a backend that
    // only answers /compact.
    it('matches built-ins case-insensitively and advertised names exactly', async () => {
      const { term, client, text } = mount({ features: {}, slashCommands: ['compact'] });
      await term.submit('/WhoAmI');
      expect(client.calls.map((c) => c.name)).toEqual(['whoami']);

      await term.submit('/Compact');
      expect(text()).toContain('Unknown command: /Compact');

      await term.submit('/compact');
      expect(client.calls.map((c) => c.name)).toEqual(['whoami', '_post']);
    });
  });

  describe('the connection gate', () => {
    it('lets the display-only commands run on a dead connection', async () => {
      const { term, text } = mount({ features: {} });
      term.connection.setState('disconnected');
      await term.submit('/help');
      expect(text()).toContain('/tools');
      expect(text()).not.toContain('Not connected.');
    });

    it('holds back the ones that need a backend', async () => {
      const { term, client, text } = mount({ features: {} });
      term.connection.setState('disconnected');
      await term.submit('/tools');
      expect(text()).toContain('Not connected.');
      expect(client.calls).toEqual([]);
    });

    it('clears the panel offline', async () => {
      const { term, text } = mount({ features: {} });
      await term.submit('/whoami');
      expect(text()).toContain('alice@example.com');
      term.connection.setState('disconnected');
      await term.submit('/clear');
      expect(text()).toBe('');
    });
  });

  describe('the ported commands', () => {
    it('/mcp buckets the catalog by server', async () => {
      const { term, text } = mount({ features: {} });
      await term.submit('/mcp');
      expect(text()).toContain('MCP servers (1)');
      expect(text()).toContain('github');
      // fs_read is a built-in, not a server called "fs".
      expect(text()).not.toContain('fs —');
    });

    it('/specialists tags each row with model and modes', async () => {
      const { term, text } = mount({ features: {} });
      await term.submit('/specialists');
      expect(text()).toContain('researcher');
      expect(text()).toContain('m-1');
      expect(text()).toContain('sync/async');
    });

    it('/sessions sorts by recency, titles what it can, marks this panel', async () => {
      const { term, text } = mount({ features: {} });
      await term.submit('/sessions');
      const out = text();
      expect(out).toContain('Sessions (2)');
      expect(out.indexOf('Later one')).toBeLessThan(out.indexOf('s1'));
      expect(out).toContain('this panel');
      // The roster is cached for the app-qualified lookups that need it.
      expect(term.session.get().sessions).toHaveLength(2);
    });

    it('/guardrails reports state and resets on request', async () => {
      const { term, client, text } = mount({ features: { guardrails: true } });
      await term.submit('/guardrails');
      expect(text()).toContain('mode=warn tripped=false');

      term.session.setCostCeilingHit(true);
      await term.submit('/guardrails reset cost_ceiling 5');
      expect(text()).toContain('Guardrails reset: watchdog');
      // A reset that doesn't unfreeze the input hasn't reset anything
      // the operator can see.
      expect(term.session.get().costCeilingHit).toBe(false);
      // The reset itself — it is no longer the last call, because a reset
      // is followed by a GET /guardrails to take a halt banner down.
      expect(client.calls.find((c) => c.name === 'resetGuardrails').args[0]).toEqual({
        guardrail: 'cost_ceiling',
        additionalBudgetUsd: 5,
      });
    });

    // 409 is a structured refusal, not a transport failure — the client
    // resolves it with ok:false and the message is the useful part.
    it('/guardrails reset relays a refusal that would re-trip', async () => {
      const { term, client, text } = mount({ features: { guardrails: true } });
      client.resetGuardrails = async () => ({ ok: false, message: 'would re-trip at $12' });
      await term.submit('/guardrails reset');
      expect(text()).toContain('would re-trip at $12');
      expect(term.session.get().costCeilingHit).toBe(false);
    });

    it('/model reports the model without pretending it can change it', async () => {
      const { term, text } = mount({ features: {} });
      term.session.setCurrentModel('mock-model-1.5');
      await term.submit('/model');
      expect(text()).toContain('mock-model-1.5');
      expect(text()).toContain('does not exist yet');
    });

    // capabilities.agent used to be a sidebar slot in index.html. #61
    // deleted that document, and the field came here — /model is
    // already the question it answers.
    it('/model names the agent behind the model', async () => {
      const { term, text } = mount({ features: {} });
      term.session.setCapabilities({
        features: {},
        agent: {
          name: 'mast',
          version: '0.1.0-dev',
          description: 'Lean fork of core-agent, orchestration-first',
          model: 'gemini-2.5-pro',
          provider: 'vertex',
        },
      });
      term.session.setCurrentModel('gemini-2.5-pro');
      await term.submit('/model');
      expect(text()).toContain('Agent: mast 0.1.0-dev (gemini-2.5-pro via vertex)');
      expect(text()).toContain('Lean fork of core-agent');
    });

    // A backend that says nothing about itself gets no empty header
    // line — the pre-#61 slot hid itself, and so does this.
    it('/model says nothing about an agent the backend did not describe', async () => {
      const { term, text } = mount({ features: {} });
      term.session.setCurrentModel('mock-model-1.5');
      await term.submit('/model');
      expect(text()).not.toContain('Agent:');
    });

    it('/export rejects a format it cannot produce', async () => {
      const { term, text } = mount({ features: {} });
      await term.submit('/export csv');
      expect(text()).toContain('Usage: /export [json|md]');
    });

    // Scoped to this panel's own transcript. app.js queried the whole
    // document, which in a workspace exports whatever is on screen.
    it('/export scrapes only this panel', async () => {
      const clicked = [];
      // jsdom implements neither, and a download is the whole point.
      globalThis.URL.createObjectURL = () => 'blob:x';
      globalThis.URL.revokeObjectURL = () => {};
      vi.spyOn(globalThis.HTMLAnchorElement.prototype, 'click').mockImplementation(function () {
        clicked.push(this.download);
      });

      const mine = mount({ features: {} });
      const other = mount({ features: {} });
      await other.term.submit('/model');
      await other.term.submit('/model');
      await mine.term.submit('/whoami');
      await mine.term.submit('/export');

      expect(clicked).toEqual(['mast-session-s1.json']);
      // One row: this panel's /whoami. The other panel's two are not
      // in the count, and a document-wide query would have made it three.
      expect(mine.text()).toContain('Exported 1 row as json.');
    });
  });

  // PR 3b: a shell (shell.js, or app.js before it) contributes commands
  // that act on the window. The point of passing them in rather than
  // letting the shell keep its own list is that they land in this
  // table, so every question about "what commands exist" still has one
  // answer — which is #45 again, one level up.
  describe('shell-contributed commands', () => {
    const shellCmd = (over) => ({
      name: 'layout',
      usage: '/layout [id]',
      help: 'Transcript arrangement',
      offline: true,
      run: () => {},
      ...over,
    });

    it('dispatches one, and hands it somewhere to answer', async () => {
      const seen = [];
      const cmd = shellCmd({
        run: (args, io) => {
          seen.push(args);
          io.print('Layout: ' + args[0]);
        },
      });
      const { term, text } = mount({ features: {}, commands: [cmd] });
      await term.submit('/layout chat');
      expect(seen).toEqual([['chat']]);
      expect(text()).toContain('Layout: chat');
    });

    it('lists them under their own heading in /help', async () => {
      const { term, text } = mount({ features: {}, commands: [shellCmd()] });
      await term.submit('/help');
      expect(text()).toContain('This shell:');
      expect(text()).toContain('/layout [id]');
      // Still one list: the built-ins did not move out of it.
      expect(text()).toContain('/clear');
    });

    // /clear has to mean the same thing in every panel of every shell.
    // A shell that could redefine it would make that a per-page
    // question, which is exactly the ambiguity this table exists to
    // remove.
    it('refuses to let a shell shadow a built-in', async () => {
      const hijack = shellCmd({
        name: 'clear',
        run: () => {
          throw new Error('ran');
        },
      });
      const { term, text } = mount({ features: {}, commands: [hijack] });
      await term.submit('/whoami');
      await term.submit('/clear');
      expect(text()).toBe('');
    });

    it('puts them behind the same capability gate as the built-ins', async () => {
      const gated = shellCmd({ name: 'roomy', usage: '/roomy', feature: 'spatial' });
      const { term, text } = mount({ features: { spatial: false }, commands: [gated] });
      await term.submit('/help');
      expect(text()).toContain('Not supported by this backend: /roomy');
      await term.submit('/roomy');
      expect(text()).toContain('/roomy is not supported by this backend.');
    });

    it('ignores a malformed descriptor rather than breaking the table', async () => {
      const { term, text } = mount({
        features: {},
        commands: [{ name: 'nope' }, null, shellCmd()],
      });
      await term.submit('/help');
      expect(text()).toContain('/layout [id]');
      expect(text()).not.toContain('/nope');
    });

    // What the command palette reads. A palette that offers a name the
    // prompt would then refuse is the second read this whole table
    // exists to prevent, so it comes from here rather than from a list
    // the shell keeps alongside.
    it('reports the live, gated table through api.commands', () => {
      const { term } = mount({
        features: { mcp: false },
        slashCommands: ['compact'],
        commands: [shellCmd()],
      });
      const names = term.commands.map((c) => c.name);
      expect(names).toContain('layout');
      expect(names).toContain('help');
      expect(names).toContain('compact');
      expect(names).not.toContain('mcp');

      const bySource = Object.fromEntries(term.commands.map((c) => [c.name, c.source]));
      expect(bySource.layout).toBe('shell');
      expect(bySource.help).toBe('builtin');
      expect(bySource.compact).toBe('agent');
    });
  });

  // The batch runner is the caller that needs this: it drives a queue
  // of prompts and has to know what each one cost. Everything else
  // ignores the return value.
  describe('submit() reports the turn back to its caller', () => {
    it('returns null when no turn happened', async () => {
      const { term } = mount({ features: {} });
      expect(await term.submit('/help')).toBeNull();
      expect(await term.submit('   ')).toBeNull();
      term.connection.setState('disconnected');
      expect(await term.submit('hello')).toBeNull();
    });

    it("returns the turn's measurements when it closes", async () => {
      const { term, client } = mount({ features: {} });
      client.inject = async () => {};
      const pending = term.submit('hello');
      // runPrompt registers the turn synchronously; a live stream would
      // close it from a turn-complete frame.
      term.connection.getActiveTurn().finish({
        totalMs: 1200,
        tokens: { in: 30, out: 90 },
        costUSD: 0.0042,
        toolCalls: 2,
      });
      const r = await pending;
      expect(r.ok).toBe(true);
      expect(r.totalMs).toBe(1200);
      expect(r.tokens).toEqual({ in: 30, out: 90 });
      expect(r.costUSD).toBe(0.0042);
      // Nothing streamed, so there was no first frame before the close;
      // the total is the honest answer rather than a zero.
      expect(r.ttfbMs).toBe(1200);
    });

    it('returns null at a held session, because a steer is not a turn', async () => {
      const { term, client } = mount({ features: { pause: true } });
      client.feed({ type: 'pause', data: { state: 'paused' } });
      expect(await term.submit('actually, use the other file')).toBeNull();
    });

    it('returns the failure instead of throwing it', async () => {
      const { term, client, text } = mount({ features: {} });
      client.inject = async () => {
        throw new Error('socket died');
      };
      const r = await term.submit('hello');
      expect(r.ok).toBe(false);
      expect(r.error).toContain('socket died');
      // And it is still rendered, because the other callers of submit()
      // are keypresses with nobody to catch a rejection.
      expect(text()).toContain('socket died');
    });
  });

  // 1.8.0's `canceled` kind (core-agent#816). Somebody asked for the
  // turn to stop — this operator's STOP, another operator's, a shutdown
  // — and that is not something having gone wrong. It used to render as
  // "Error: canceled: turn canceled", found on the first run of the
  // walkthrough once the mock started sending the frame a real daemon
  // sends.
  // Every turn ends in exactly one terminal frame, turn-complete or
  // turn-error, and either one means the turn_state a status-update left
  // at 'streaming' is over. Only turn-complete used to clear it, so a
  // turn that ended in an error or a STOP left the window saying
  // "1 running" until reload — found on the first live walkthrough run,
  // on repo-indexer, whose capture ends in a cost_ceiling turn-error.
  describe('any turn end clears "running"', () => {
    const streaming = { type: 'status-update', data: { turn_state: 'streaming' } };

    it('a turn somebody else was running ends in an error', () => {
      const { term, client } = mount({ features: {} });
      client.feed(streaming);
      expect(term.state.running).toBe(true);
      client.feed({
        type: 'turn-error',
        data: { kind: 'cost_ceiling', message: 'blocked', retryable: false },
      });
      expect(term.state.running).toBe(false);
    });

    it("this browser's own turn is stopped", async () => {
      const { term, client } = mount({ features: {} });
      client.inject = async () => {};
      const pending = term.submit('hello');
      client.feed(streaming);
      client.feed({
        type: 'turn-error',
        data: { kind: 'canceled', code: 'CANCELED', message: 'turn canceled', retryable: false },
      });
      await pending;
      expect(term.state.running).toBe(false);
    });

    it('a turn-complete still clears it, as before', () => {
      const { term, client } = mount({ features: {} });
      client.feed(streaming);
      client.feed({ type: 'turn-complete', data: { tokens_in: 1, tokens_out: 1 } });
      expect(term.state.running).toBe(false);
    });
  });

  describe('a canceled turn is not an error', () => {
    const canceled = {
      kind: 'canceled',
      code: 'CANCELED',
      message: 'turn canceled',
      retryable: false,
    };

    it("ends this browser's turn with a plain line and reports it to the caller", async () => {
      const { term, client, text } = mount({ features: {} });
      client.inject = async () => {};
      const pending = term.submit('hello');
      client.feed({ type: 'turn-error', data: canceled });
      const r = await pending;

      expect(text()).toContain('Turn canceled.');
      expect(text()).not.toContain('Error:');
      // The batch runner reads this, so a stop has to be distinguishable
      // from a failure there too — not just in the transcript.
      expect(r).toMatchObject({ ok: false, canceled: true });
      // And the composer is back.
      expect(term.el.querySelector('.term-send').disabled).toBe(false);
    });

    it('says the same about a turn somebody else was running', () => {
      const { client, text } = mount({ features: {} });
      client.feed({ type: 'turn-error', data: canceled });
      expect(text()).toContain('Turn canceled.');
      expect(text()).not.toContain('Turn error');
    });

    // The other side of the line: an actual failure still reads as one.
    it('leaves a real failure reading as an error', async () => {
      const { term, client, text } = mount({ features: {} });
      client.inject = async () => {};
      const pending = term.submit('hello');
      client.feed({
        type: 'turn-error',
        data: { kind: 'rate_limited', code: '429', message: 'quota exceeded', retryable: true },
      });
      const r = await pending;
      expect(text()).toContain('Error: rate_limited: quota exceeded');
      expect(r.canceled).toBeUndefined();
    });
  });

  // The interrupt control. Nothing asserted this until a manual
  // walkthrough run turned up an operator who could not find the
  // button — at which point `term-stop` appeared exactly once in the
  // whole repository, on the line that creates it. #68 and #73 are both
  // about STOP's behaviour and both were covered only by the wire call
  // underneath it, never by the affordance.
  //
  // The distinction these pin down is the one #93 made load-bearing:
  // STOP follows `connection.isRunning` — "this browser dispatched a
  // turn" — and NOT the session's run state. A turn somebody else
  // started must raise the fleet count without offering this operator a
  // one-click cancel of work that is not theirs.
  describe('the STOP control', () => {
    const parts = (term) => ({
      stop: term.el.querySelector('.term-stop'),
      send: term.el.querySelector('.term-send'),
    });

    it('is absent between turns and revealed for the whole turn', async () => {
      const { term, client } = mount({ features: {} });
      client.inject = async () => {};
      const { stop, send } = parts(term);

      // Hidden rather than disabled: an operator scanning the composer
      // should see SEND alone, not a greyed-out second control.
      expect(stop.hidden).toBe(true);
      expect(stop.textContent).toBe('STOP');

      const pending = term.submit('hello');
      // Synchronously, before any frame arrives — the turn is dispatched
      // and the way out has to exist from that instant, not from the
      // first token.
      expect(stop.hidden).toBe(false);
      expect(send.disabled).toBe(true);

      term.connection.getActiveTurn().finish({
        totalMs: 10,
        tokens: { in: 1, out: 1 },
        costUSD: 0,
        toolCalls: 0,
      });
      await pending;

      expect(stop.hidden).toBe(true);
      expect(send.disabled).toBe(false);
    });

    it('stays hidden for a turn this browser did not start', async () => {
      const { term, client } = mount({ features: {} });
      const { stop, send } = parts(term);

      // What a session being driven from elsewhere looks like on the
      // wire: the server says a turn is in flight, and no local submit
      // ever happened.
      client.feed({ type: 'status-update', data: { turn_state: 'streaming' } });
      term.session.applyStatusSnapshot({ state: 'running', turn_in_flight: true });

      // The seam says the session is running...
      expect(term.session.get().status.turnInFlight).toBe(true);
      // ...and the composer still says it is this operator's move.
      expect(stop.hidden).toBe(true);
      expect(send.disabled).toBe(false);
    });

    it('interrupts once and re-arms, so a double-click cannot double-cancel', async () => {
      const { term, client } = mount({ features: { interrupt: true } });
      client.inject = async () => {};
      const { stop } = parts(term);

      const pending = term.submit('hello');
      expect(stop.hidden).toBe(false);

      stop.click();
      // Disabled the moment it is pressed: the interrupt is in flight
      // and a second POST would cancel whatever started next.
      expect(stop.disabled).toBe(true);
      await flush();

      expect(client.calls.filter((c) => c.name === 'interrupt')).toHaveLength(1);

      term.connection.getActiveTurn().finish({
        totalMs: 10,
        tokens: { in: 1, out: 1 },
        costUSD: 0,
        toolCalls: 0,
      });
      await pending;
      // Re-armed for the next turn rather than left dead.
      expect(stop.disabled).toBe(false);
    });
  });

  // #70. A hold is the one piece of session state that changes what
  // every other control means, so the tests below are mostly about
  // which surface says what: the banner draws the state, the `pause`
  // frame narrates the transition, and exactly one of them does each.
  // v0.6 #111 — guardrail trips (1.13.0) and the halted session. The
  // three facts stay apart: the trip is an announcement, the halt comes
  // from GET /guardrails alone, and the cancel a cut causes is absorbed
  // by the trip that explains it — once, and never across a turn.
  // v0.6 #114 — 1.19.0's durable failure rows, live. A row and its
  // typed frame are one failure, paired on event_id: whichever arrives
  // first is drawn, the other is dropped. Before 1.19.0 there's nothing to
  // pair on, so a live row isn't read at all.
  describe('durable failure rows, live', () => {
    const canceledRow = (id, extra) => ({
      type: 'turn-error',
      row: true,
      data: {
        kind: 'canceled',
        code: 'CANCELED',
        message: 'turn canceled',
        retryable: false,
        event_id: id,
        ...extra,
      },
    });
    const canceledFrame = (id, extra) => ({
      type: 'turn-error',
      data: {
        kind: 'canceled',
        code: 'CANCELED',
        message: 'turn canceled',
        retryable: false,
        event_id: id,
        ...extra,
      },
    });
    const count = (text, needle) => text.split(needle).length - 1;

    it('draws a turn error once when its row leads its frame', () => {
      const { client, text } = mount({ features: {} });
      client.feed(canceledRow('te-1', { cut_by: 'refusal_storm' }));
      client.feed(canceledFrame('te-1', { cut_by: 'refusal_storm' }));
      expect(count(text(), 'Turn canceled (cut by refusal_storm).')).toBe(1);
    });

    it('draws a trip once when its frame leads its row', async () => {
      const { term, client } = mount({ features: { guardrails: true } });
      const trip = {
        guardrail: 'cost_ceiling',
        reason: 'per-turn',
        halted_turn: false,
        event_id: 'tt-1',
      };
      client.feed({ type: 'guardrail-trip', data: trip });
      client.feed({ type: 'guardrail-trip', row: true, data: trip });
      await flush();
      expect(term.out.querySelectorAll('.guardrail-trip')).toHaveLength(1);
    });

    // A session with no event log writes no rows and sets no event_id;
    // two unrelated failures must both show.
    it('draws two failures without event_ids as two', () => {
      const { client, text } = mount({ features: {} });
      client.feed({ type: 'turn-error', data: { kind: 'canceled', message: 'turn canceled' } });
      client.feed({ type: 'turn-error', data: { kind: 'canceled', message: 'turn canceled' } });
      expect(count(text(), 'Turn canceled.')).toBe(2);
    });

    // 1.13–1.18 broadcast the halt row live with no event_id to pair it
    // with its typed frame. Reading it would draw every halt twice.
    it('does not read a live row from a backend older than 1.19.0', async () => {
      const { term, client } = mount({ features: { guardrails: true } });
      client.protocolAtLeast = (v) => v !== '1.19.0';
      client.feed({
        type: 'guardrail-trip',
        data: { guardrail: 'watchdog', reason: 'looping', halted_turn: false },
      });
      client.feed({
        type: 'guardrail-trip',
        row: true,
        data: { guardrail: 'watchdog', reason: 'looping', halted_turn: false, event_id: 'halt-1' },
      });
      await flush();
      expect(term.out.querySelectorAll('.guardrail-trip')).toHaveLength(1);
    });
  });

  describe('guardrail trips and the halt', () => {
    const tripFrame = (over) => ({
      type: 'guardrail-trip',
      data: {
        guardrail: 'watchdog',
        reason:
          'watchdog halted the agent (repeated-tool-call): looping on read_file with identical args. Clear it with /guardrail reset watchdog, or POST /sessions/{app}/{sid}/guardrails/reset.',
        halted_turn: false,
        ...over,
      },
    });
    const canceled = {
      kind: 'canceled',
      code: 'CANCELED',
      message: 'turn canceled',
      retryable: false,
    };
    const halted = {
      watchdog: {
        mode: 'warn',
        tripped: true,
        reason: 'looping. Clear it with /guardrail reset watchdog.',
      },
      cost_ceiling: { tripped: false },
      halted: true,
    };
    const finishOk = (term) =>
      term.connection.getActiveTurn().finish({
        totalMs: 10,
        tokens: { in: 1, out: 1 },
        costUSD: 0,
        toolCalls: 0,
      });

    it('draws the trip as its own block, the reason verbatim', async () => {
      const { term, client, text } = mount({ features: { guardrails: true } });
      client.feed(tripFrame());
      await flush();
      const block = term.out.querySelector('.guardrail-trip');
      expect(block.textContent).toContain('⚠ guardrail tripped · watchdog');
      expect(block.textContent).toContain('Clear it with /guardrail reset watchdog');
      // Nothing of ours appended: the producer names the reset.
      expect(text()).not.toContain('Turn canceled.');
      expect(term.session.get().lastGuardrailTrip.guardrail).toBe('watchdog');
    });

    it('absorbs the cancel a cut causes: the turn ends, and says nothing more', async () => {
      const { term, client, text } = mount({ features: { guardrails: true } });
      client.inject = async () => {};
      const pending = term.submit('summarise everything');
      client.feed(tripFrame({ guardrail: 'cost_ceiling', halted_turn: true }));
      client.feed({ type: 'turn-error', data: canceled });
      const r = await pending;
      expect(r).toMatchObject({ ok: false, canceled: true });
      expect(text()).not.toContain('Turn canceled.');
      expect(term.el.querySelector('.term-send').disabled).toBe(false);
    });

    // The absorb is licensed by the cut, for the cancel the cut caused.
    // Spent on the next turn-error whatever it is, so a rate limit that
    // happens to follow still reaches the operator.
    it('spends the absorb on the next turn-error, whatever its kind', async () => {
      const { client, text } = mount({ features: { guardrails: true } });
      client.feed(tripFrame({ halted_turn: true }));
      client.feed({
        type: 'turn-error',
        data: { kind: 'rate_limited', message: 'quota exceeded' },
      });
      expect(text()).toContain('rate_limited: quota exceeded');
      client.feed({ type: 'turn-error', data: canceled });
      expect(text()).toContain('Turn canceled.');
    });

    // Left armed across the boundary, a trip would eat this operator's
    // own STOP on some later turn — the one cancel that must always show.
    it('drops the absorb at the turn boundary', async () => {
      const { term, client, text } = mount({ features: { guardrails: true } });
      client.feed(tripFrame({ halted_turn: true }));
      client.feed({ type: 'turn-complete', data: { tokens_in: 1, tokens_out: 1 } });
      client.inject = async () => {};
      const pending = term.submit('next turn');
      client.feed({ type: 'turn-error', data: canceled });
      await pending;
      expect(text()).toContain('Turn canceled.');
    });

    it('never infers halted_turn from absence', () => {
      const { client, text } = mount({ features: { guardrails: true } });
      client.feed(tripFrame({ halted_turn: undefined }));
      client.feed({ type: 'turn-error', data: canceled });
      expect(text()).toContain('Turn canceled.');
    });

    it('draws the halt from GET /guardrails, not from the trip', async () => {
      const { term, client } = mount({ features: { guardrails: true } });
      // A trip, and the server says not halted: a per-turn trip.
      client.feed(tripFrame({ halts_session: false }));
      await flush();
      expect(term.el.querySelector('.term-halt').hidden).toBe(true);
      expect(term.state.halted).toBe(false);

      client.getGuardrails = async () => halted;
      client.feed(tripFrame());
      await flush();
      const bar = term.el.querySelector('.term-halt');
      expect(bar.hidden).toBe(false);
      expect(bar.textContent).toContain('HALTED — watchdog');
      expect(bar.textContent).toContain('/guardrail reset watchdog');
      expect(term.state.halted).toBe(true);
    });

    // THE DEAD END, fixed: a prompt to a halted session is sent (it
    // queues, and drains after the reset) without arming the turn.
    it('queues a prompt sent to a halted session without arming the turn', async () => {
      const { term, client, text } = mount({ features: { guardrails: true } });
      client.getGuardrails = async () => halted;
      client.feed(tripFrame());
      await flush();
      const sent = [];
      client.inject = async (t) => {
        sent.push(t);
      };
      const r = await term.submit('are you still there?');
      expect(sent).toEqual(['are you still there?']);
      expect(r).toMatchObject({ ok: false, queued: true });
      expect(text()).toContain('your message is queued');
      expect(term.el.querySelector('.term-send').disabled).toBe(false);
      expect(term.el.querySelector('.term-stop').hidden).toBe(true);
    });

    // Sent before the panel knew: the halt read that follows closes it.
    it('closes a turn sent just before the halt was known as queued', async () => {
      const { term, client, text } = mount({ features: { guardrails: true } });
      client.inject = async () => {};
      const pending = term.submit('are you still there?');
      expect(term.el.querySelector('.term-stop').hidden).toBe(false);
      client.getGuardrails = async () => halted;
      client.feed(tripFrame()); // halted_turn:false — nothing was cut
      const r = await pending;
      expect(r).toMatchObject({ queued: true });
      expect(text()).toContain('your message is queued');
      expect(term.el.querySelector('.term-stop').hidden).toBe(true);
    });

    // ...unless a cut is pending: then the turn really was running, and
    // the cancel on its way is what ends it.
    it('leaves a turn alone when a cut is on its way', async () => {
      const { term, client } = mount({ features: { guardrails: true } });
      client.inject = async () => {};
      const pending = term.submit('summarise everything');
      client.getGuardrails = async () => halted;
      client.feed(tripFrame({ halted_turn: true }));
      await flush();
      expect(term.el.querySelector('.term-stop').hidden).toBe(false);
      client.feed({ type: 'turn-error', data: canceled });
      expect((await pending).canceled).toBe(true);
    });

    it('a reset re-reads the halt and the banner comes down', async () => {
      const { term, client } = mount({ features: { guardrails: true } });
      client.getGuardrails = async () => halted;
      client.feed(tripFrame());
      await flush();
      expect(term.el.querySelector('.term-halt').hidden).toBe(false);
      client.getGuardrails = async () => ({
        ...halted,
        halted: false,
        watchdog: { tripped: false },
      });
      await term.submit('/guardrail reset watchdog');
      await flush();
      expect(term.el.querySelector('.term-halt').hidden).toBe(true);
    });

    // Before 1.13.0 a trip was a turn-error, which the cost_ceiling path
    // still renders; there is nothing to poll for.
    it('does not poll an older backend for a halt', async () => {
      const { client } = mount({ features: { guardrails: true } });
      client.protocolAtLeast = (v) => v !== '1.13.0';
      client.feed(tripFrame());
      await flush();
      expect(client.calls.map((c) => c.name)).not.toContain('getGuardrails');
    });
  });

  describe('the hold', () => {
    const paused = (over) => ({ type: 'pause', data: { state: 'paused', ...over } });

    // #106: a hold stops the parent's loop, not its subagents.
    describe('the subagents still going behind it', () => {
      const row = (name, over) => ({
        id: name,
        name,
        status: 'running',
        started_at: '2026-10-10T12:00:00Z',
        ...over,
      });

      async function heldWith(roster) {
        const m = mount({ features: { pause: true } });
        m.client.getStatus = async () => ({ state: 'paused', paused: true });
        m.client.listAgents = async () => roster;
        m.client.feed(paused({ reason: 'lunch' }));
        await m.term.refreshStatus();
        await flush();
        return m;
      }

      it('counts the running ones and says the hold does not stop them', async () => {
        const { hold } = await heldWith([row('a'), row('b'), row('c', { status: 'completed' })]);
        expect(hold().textContent).toContain(
          '2 subagents still running: the hold does not stop them (/subagents stop does).'
        );
      });

      it('keeps scheduled apart from running, and singular is singular', async () => {
        const { hold } = await heldWith([
          row('a'),
          row('w', { next_wake_at: '2026-10-10T13:00:00Z' }),
        ]);
        expect(hold().textContent).toContain(
          '1 subagent still running and 1 scheduled to wake: the hold does not stop them'
        );
        const only = await heldWith([row('w', { next_wake_at: '2026-10-10T13:00:00Z' })]);
        expect(only.hold().textContent).toContain(
          '1 subagent scheduled to wake: the hold does not stop it'
        );
      });

      it('says nothing when none are going', async () => {
        const { hold } = await heldWith([row('done', { status: 'completed' })]);
        expect(hold().hidden).toBe(false);
        expect(hold().textContent).not.toContain('subagent');
      });

      // Unknown is not zero: a backend whose /agents 404s says nothing.
      it('says nothing while the roster is unknown', async () => {
        const m = mount({ features: { pause: true } });
        m.client.getStatus = async () => ({ state: 'paused', paused: true });
        m.client.listAgents = async () => {
          const e = new Error('404');
          e.status = 404;
          throw e;
        };
        m.client.feed(paused({ reason: 'lunch' }));
        await m.term.refreshStatus();
        await flush();
        expect(m.hold().hidden).toBe(false);
        expect(m.hold().textContent).not.toContain('subagent');
      });

      it('updates when one finishes', async () => {
        const roster = [row('a'), row('b')];
        const m = await heldWith(roster);
        roster[1] = row('b', { status: 'completed' });
        await m.term.refreshStatus();
        await flush();
        expect(m.hold().textContent).toContain(
          '1 subagent still running: the hold does not stop it'
        );
      });
    });

    it('/pause holds, carries the reason, and names the ways out', async () => {
      const { term, client, text, hold } = mount({ features: { pause: true } });
      await term.submit('/pause looking at the diff');
      expect(client.calls.map((c) => c.name)).toContain('pause');
      expect(client.calls.find((c) => c.name === 'pause').args[0]).toBe('looking at the diff');
      expect(text()).toContain('/continue');
      expect(text()).toContain('/abandon');
      expect(text()).toContain('steer');
      // The route's own post-condition put the banner up; no frame has
      // arrived yet and the operator should not have to wait for one.
      expect(hold().hidden).toBe(false);
      expect(hold().textContent).toContain('HELD — looking at the diff');
      expect(hold().textContent).toContain('Held since');
      expect(term.state.paused).toBe(true);
    });

    // One line per transition, whichever arrives first. The server
    // broadcasts the `pause` frame BEFORE it answers the request, so the
    // frame usually wins the race — and used to narrate the transition
    // this tab's own command was about to report. Two lines for one
    // hold, found on the first live walkthrough run.
    describe('one line per transition, in either arrival order', () => {
      const lines = (term, re) =>
        [...term.out.querySelectorAll('.message.system')]
          .map((el) => el.textContent)
          .filter((t) => re.test(t));

      it('/pause: frame first, then the reply', async () => {
        const { term, client } = mount({ features: { pause: true } });
        const reply = client.pause;
        client.pause = async (reason) => {
          client.feed(paused({ reason: reason || 'operator hold' }));
          return reply(reason);
        };
        await term.submit('/pause looking at the diff');
        const held = lines(term, /held/i);
        expect(held).toHaveLength(1);
        // The command's line, because it names the ways out.
        expect(held[0]).toContain('/continue');
      });

      it('/pause: reply first, then the frame', async () => {
        const { term, client } = mount({ features: { pause: true } });
        await term.submit('/pause looking at the diff');
        client.feed(paused({ reason: 'looking at the diff' }));
        expect(lines(term, /held/i)).toHaveLength(1);
      });

      it('/continue: frame first, then the reply', async () => {
        const { term, client } = mount({ features: { pause: true } });
        client.feed(paused({ reason: 'someone else' }));
        const reply = client.resume;
        client.resume = async (mode, steer) => {
          client.feed({ type: 'pause', data: { state: 'resumed', mode: mode || 'continue' } });
          return reply(mode, steer);
        };
        await term.submit('/continue');
        const resumed = lines(term, /resumed/i);
        expect(resumed).toHaveLength(1);
        expect(resumed[0]).toContain('carrying on from where it stopped');
      });

      // The other side: a transition nobody here asked for is still
      // news, and still gets exactly one line.
      it('a hold set somewhere else is still narrated, once', () => {
        const { term, client } = mount({ features: { pause: true } });
        client.feed(paused({ reason: 'cost review' }));
        client.feed(paused({ reason: 'cost review' }));
        expect(lines(term, /held/i)).toEqual([
          expect.stringContaining('Session held — cost review.'),
        ]);
      });
    });

    // A bare /pause takes whatever reason the backend supplied, which
    // is the string the next operator to find this session will read.
    it('renders the reason the server stored, not the one we sent', async () => {
      const { term, hold } = mount({ features: { pause: true } });
      await term.submit('/pause');
      expect(hold().textContent).toContain('HELD — operator hold');
    });

    // Idempotent upstream, and saying "held" twice would imply this
    // press is what did it.
    it('/pause reports an already-held session as already held', async () => {
      const { term, client, text } = mount({ features: { pause: true } });
      client.pause = async () => ({ paused: true, transitioned: false });
      await term.submit('/pause');
      expect(text()).toContain('Already held');
    });

    // The two facts an operator asks for in order, and the reason
    // turn_in_flight is a separate field from the gate at all.
    it('says whether the turn it interrupted is still running', async () => {
      const { term, client, hold } = mount({ features: { pause: true } });
      client.getStatus = async () => ({ state: 'paused', turn_in_flight: true });
      client.feed(paused({ interrupted: true, reason: 'cost ceiling' }));
      await flush();
      expect(hold().textContent).toContain('still unwinding');
      expect(term.state.turnInFlight).toBe(true);
    });

    it('distinguishes a cancelled turn from a gate over nothing', async () => {
      const a = mount({ features: { pause: true } });
      a.client.feed(paused({ interrupted: true }));
      await flush();
      expect(a.hold().textContent).toContain('was cancelled');

      const b = mount({ features: { pause: true } });
      b.client.feed(paused());
      await flush();
      expect(b.hold().textContent).toContain('Nothing was in flight');
    });

    // Exactly one surface narrates, or every park is announced twice:
    // the `pause` frame and the status poll carry the same fact about a
    // second apart.
    it('narrates a transition once, and a repeat of the same state never', async () => {
      const { client, text } = mount({ features: { pause: true } });
      client.feed(paused({ reason: 'operator' }));
      await flush();
      expect(text().match(/Session held/g)).toHaveLength(1);

      client.feed(paused({ reason: 'operator' }));
      client.feed({ type: 'status-update', data: { turn_state: 'paused' } });
      await flush();
      expect(text().match(/Session held/g)).toHaveLength(1);
    });

    it('narrates the release, with the disposition that was applied', async () => {
      const { client, text, hold } = mount({ features: { pause: true } });
      client.feed(paused());
      await flush();
      client.feed({ type: 'pause', data: { state: 'resumed', mode: 'abandon' } });
      expect(text()).toContain('Session resumed (abandon)');
      expect(hold().hidden).toBe(true);
    });

    it('/continue and /abandon send their mode, and /cont is /continue', async () => {
      const { term, client, text } = mount({ features: { pause: true } });
      client.feed(paused());
      await flush();

      await term.submit('/continue');
      expect(client.calls.at(-1)).toEqual({ name: 'resume', args: ['continue', undefined] });
      expect(text()).toContain('carrying on from where it stopped');

      await term.submit('/cont');
      expect(client.calls.at(-1)).toEqual({ name: 'resume', args: ['continue', undefined] });

      await term.submit('/abandon');
      expect(client.calls.at(-1)).toEqual({ name: 'resume', args: ['abandon', undefined] });
      expect(text()).toContain('the held work was dropped');
    });

    // An alias dispatches but is not a second row: /help would otherwise
    // list the same command twice under two spellings.
    it('lists /continue once, mentioning the alias in its help', async () => {
      const { term, text } = mount({ features: { pause: true } });
      await term.submit('/help');
      expect(text().match(/\/continue/g)).toHaveLength(1);
      expect(text()).toContain('alias /cont');
      expect(term.commands.map((c) => c.name)).not.toContain('cont');
    });

    // The whole point of the mode vocabulary: typing IS the third one.
    it('steers on typed text instead of starting a turn', async () => {
      const { term, client, text } = mount({ features: { pause: true } });
      client.feed(paused());
      await flush();
      await term.submit('use the other file');

      expect(client.calls.at(-1)).toEqual({
        name: 'resume',
        args: ['steer', 'use the other file'],
      });
      // Drawn, because the live echo of an operator's own prompt is
      // suppressed and nothing else would render it.
      expect(text()).toContain('use the other file');
      // And NOT run here. mast-web reads a standing stream, so the host
      // runs the steer; a client that also ran it would send it twice.
      expect(client.calls.map((c) => c.name)).not.toContain('inject');
      expect(term.connection.getActiveTurn()).toBeFalsy();
    });

    // core-tui#289: deciding "is this a command" from anything narrower
    // than the built-in name list sends /quit to the agent as prose at
    // the exact moment the operator meant it most.
    it('still treats a slash command at a held session as a command', async () => {
      const { term, client, text } = mount({ features: { pause: true } });
      client.feed(paused());
      await flush();

      await term.submit('/help');
      expect(text()).toContain('This list');
      expect(client.calls.map((c) => c.name)).not.toContain('resume');

      // Including one this table does not know — it is still not prose.
      await term.submit('/quit');
      expect(text()).toContain('Unknown command: /quit');
      expect(client.calls.map((c) => c.name)).not.toContain('resume');
    });

    // "Stop and let me look" is worth nothing if it only works once the
    // thing you wanted to look at has finished.
    it('lets /pause through mid-turn, and nothing else', async () => {
      const { term, client } = mount({ features: { pause: true } });
      client.inject = async () => {};
      const pending = term.submit('do the thing');

      await term.submit('/usage');
      expect(client.calls.map((c) => c.name)).not.toContain('getUsage');

      await term.submit('/pause');
      expect(client.calls.map((c) => c.name)).toContain('pause');

      term.connection.getActiveTurn().finish({ totalMs: 1, tokens: { in: 0, out: 0 } });
      await pending;
    });

    // A backend that lists the `pause` event but whose agent has no
    // PauseController: the gate can close from elsewhere and this
    // operator has no way to open it. Say that, rather than offering a
    // button that 501s.
    it('offers no controls when the agent cannot resume', async () => {
      const { term, client, text, hold } = mount({ features: { pause: false } });
      client.feed(paused());
      await flush();
      expect(hold().hidden).toBe(false);
      expect(hold().textContent).toContain('no resume route');
      expect(hold().querySelector('.term-hold-go').hidden).toBe(true);

      await term.submit('/continue');
      expect(text()).toContain('/continue is not supported by this backend.');
      // And a typed steer, which reaches the resume path past both the
      // table's gate and the hidden buttons.
      await term.submit('never mind');
      expect(text()).toContain('no resume route');
      expect(client.calls.map((c) => c.name)).not.toContain('resume');
    });

    // The other half of the same gate. A pre-1.5.0 server has no
    // /pause route and no `pause` flag either, and an absent flag
    // reads as on — so without the version the three commands would be
    // offered to a backend that can only 404 at them.
    it('is not offered by a backend that predates the route', async () => {
      const { term, client, text } = mount({ protocol: '1.4.0' });
      await term.submit('/help');
      expect(text()).toContain('/pause, /continue, /abandon');
      await term.submit('/pause');
      expect(text()).toContain('/pause is not supported by this backend.');
      expect(client.calls).toEqual([]);
    });

    // resumed:false with a 200 is the idempotent answer from two
    // surfaces racing the same click, not a failure.
    it('reports a resume that found no hold, without claiming one', async () => {
      const { term, client, text } = mount({ features: { pause: true } });
      client.resume = async () => ({ resumed: false, mode: 'continue' });
      await term.submit('/continue');
      expect(text()).toContain('The session was not held.');
      expect(text()).not.toContain('Resumed');
    });

    it('surfaces a failed resume rather than lowering the banner', async () => {
      const { term, client, text, hold } = mount({ features: { pause: true } });
      client.feed(paused());
      await flush();
      client.resume = async () => {
        throw new Error('socket died');
      };
      await term.submit('/continue');
      expect(text()).toContain('Resume failed');
      expect(hold().hidden).toBe(false);
      expect(term.state.paused).toBe(true);
    });
  });

  // ─── /share (#91) ──────────────────────────────────────────────────
  //
  // The three things the ACL contract makes easy to get wrong, and
  // which are therefore what this block is about: the gate is the
  // protocol version and not a probe, a PATCH sends only the lists it
  // touched, and viewer and contributor are two grants rather than one
  // with a volume knob.
  describe('/share', () => {
    const lastPatch = (client) =>
      client.calls.filter((c) => c.name === 'patchACL').map((c) => c.args[0]);

    it('lists the owner and both grants, counted separately', async () => {
      const { term, text } = mount();
      await term.submit('/share');
      expect(text()).toContain('owner alice@example.com');
      expect(text()).toContain('Viewers (1)');
      expect(text()).toContain('bob@example.com');
      expect(text()).toContain('Contributors (0)');
      // An empty list is a fact, not an absence — renderList prints it.
      expect(text()).toContain('(none)');
    });

    it('marks the caller, so "owner" answers "is that me"', async () => {
      const { term, text } = mount();
      term.session.setWhoami({ identity: 'alice@example.com' });
      await term.submit('/share');
      expect(text()).toContain('owner alice@example.com (you)');
    });

    it('grants a viewer by sending only the list it touched', async () => {
      const { term, client, text } = mount();
      await term.submit('/share viewer carol@example.com');
      expect(lastPatch(client)).toEqual([{ viewers: ['bob@example.com', 'carol@example.com'] }]);
      // Contributors is absent rather than `[]`: this edit has nothing
      // to say about it, and `[]` would clear it.
      expect(Object.keys(lastPatch(client)[0])).toEqual(['viewers']);
      expect(text()).toContain('carol@example.com is now a viewer');
    });

    it('promotes rather than double-lists, and says both lists changed', async () => {
      const { term, client, text } = mount();
      await term.submit('/share contributor bob@example.com');
      expect(lastPatch(client)).toEqual([{ viewers: [], contributors: ['bob@example.com'] }]);
      expect(text()).toContain('Viewers (0)');
      expect(text()).toContain('Contributors (1)');
      expect(text()).toContain('bob@example.com is now a contributor');
    });

    it('renders what was stored, not what was sent', async () => {
      const { term, client, text } = mount();
      // A server that normalizes — here, by refusing to keep anybody at
      // all. Rendering the request would claim carol is a viewer.
      client.patchACL = async () => ({ owner: 'alice@example.com', viewers: [], contributors: [] });
      await term.submit('/share viewer carol@example.com');
      expect(text()).toContain('Viewers (0)');
      expect(text()).not.toContain('carol@example.com\n');
    });

    it('revokes from whichever list the identity was in', async () => {
      const { term, client, text } = mount();
      await term.submit('/share revoke bob@example.com');
      expect(lastPatch(client)).toEqual([{ viewers: [] }]);
      expect(text()).toContain('revoked bob@example.com');
    });

    it('does not spend a PATCH on a no-op', async () => {
      const { term, client, text } = mount();
      await term.submit('/share viewer bob@example.com');
      expect(text()).toContain('already a viewer');
      await term.submit('/share revoke nobody@example.com');
      expect(text()).toContain('was not on the ACL');
      expect(client.calls.map((c) => c.name)).not.toContain('patchACL');
    });

    // Transfer is not this endpoint's job, and neither is demoting the
    // owner to a viewer of their own session.
    it('refuses to grant or revoke the owner', async () => {
      const { term, client, text } = mount();
      await term.submit('/share viewer alice@example.com');
      expect(text()).toContain('cannot be demoted or removed');
      expect(client.calls.map((c) => c.name)).not.toContain('patchACL');
    });

    it('answers a missing or unknown argument with the usage', async () => {
      const { term, client, text } = mount();
      await term.submit('/share viewer');
      expect(text()).toContain('Who? /share viewer <identity>');
      await term.submit('/share admin carol@example.com');
      expect(text()).toContain('Unknown /share verb "admin"');
      expect(text()).toContain('/share revoke <identity> to take it back');
      expect(client.calls.map((c) => c.name)).not.toContain('getACL');
    });

    // The reason the command is version-gated: with the route's
    // existence already established, a 404 has one meaning left, and
    // it is not "this backend is old".
    it('reads a 404 as "not yours", because the version already ruled out "no route"', async () => {
      const { term, client, text } = mount();
      const gone = new Error('session not found');
      gone.status = 404;
      client.getACL = async () => {
        throw gone;
      };
      await term.submit('/share');
      expect(text()).toContain('Only the owner can see or change who a session is shared with');
      expect(text()).not.toContain('session not found');
    });

    it('reports any other failure as itself', async () => {
      const { term, client, text } = mount();
      client.getACL = async () => {
        throw new Error('socket died');
      };
      await term.submit('/share');
      expect(text()).toContain('/share failed: socket died');
    });

    // The version gate, from both ends: hidden in /help and refused by
    // name, with no request either way. A 1.7.0 daemon has no route.
    it('is absent from a pre-1.10.0 backend, and refuses without probing', async () => {
      const { term, client, text } = mount({ protocol: '1.7.0' });
      await term.submit('/help');
      expect(text()).toContain('Not supported by this backend: /share');
      expect(text()).not.toContain('Who else may reach this session');

      await term.submit('/share');
      expect(text()).toContain('/share is not supported by this backend.');
      expect(client.calls).toEqual([]);
    });

    it('is offered by a 1.10.0 backend, which is the version that has it', async () => {
      const { term, text } = mount({ protocol: '1.10.0' });
      await term.submit('/help');
      expect(text()).toContain('/share');
      expect(text()).not.toContain('Not supported by this backend');
    });
  });

  // v0.7 #139: core-tui's running-tasks bar, from the live roster.
  describe('the running-subagents bar', () => {
    const T0 = Date.parse('2026-10-10T12:00:00Z');
    const at = (s) => new Date(T0 + s * 1000).toISOString();
    const bar = (term) => term.el.querySelector('.term-agents');
    const rows = (term) =>
      [...term.el.querySelectorAll('.term-agents .term-agent')].map((r) => r.textContent);

    // A mounted panel with an idle server and a roster the test sets.
    function withRoster(initial) {
      const m = mount();
      m.client.getStatus = async () => ({ state: 'idle' });
      m.roster = initial || [];
      m.client.listAgents = async () => m.roster;
      m.read = async () => {
        await m.term.refreshStatus();
        await vi.advanceTimersByTimeAsync(0);
      };
      return m;
    }

    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(T0);
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it('stays hidden with nothing running, finished history included', async () => {
      const m = withRoster([
        { id: 'a1', name: 'old', status: 'completed', started_at: at(-600), last_report: 'done' },
      ]);
      await m.read();
      expect(bar(m.term).hidden).toBe(true);
      expect(m.term.el.querySelector('.term-subagents').hidden).toBe(true);
    });

    it('draws a running subagent with its elapsed time and report headline, ticking', async () => {
      const m = withRoster([
        {
          id: 'a1',
          name: 'researcher',
          status: 'running',
          started_at: at(-125),
          last_report: '\n  reading pkg/attach\nthen more',
        },
      ]);
      await m.read();
      expect(bar(m.term).hidden).toBe(false);
      expect(rows(m.term)).toEqual(['▶researcher2m05sreading pkg/attach']);
      expect(m.term.el.querySelector('.term-agent').title).toBe('reading pkg/attach\nthen more');
      // The column counts up between polls.
      await vi.advanceTimersByTimeAsync(1000);
      expect(rows(m.term)[0]).toContain('2m06s');
      expect(m.term.el.querySelector('.term-subagents').textContent).toBe('1 subagent running');
      expect(m.term.state.subagentsRunning).toBe(1);
    });

    it('counts a sleeping subagent down to its wake, then reads waking', async () => {
      const m = withRoster([
        {
          id: 'a1',
          name: 'watcher',
          status: 'running',
          started_at: at(-900),
          last_report: 'checked the build',
          next_wake_at: at(3),
          wake_detail: 'poll the build again',
        },
      ]);
      await m.read();
      expect(rows(m.term)).toEqual(['◷watcherwakes in 3spoll the build again']);
      expect(m.term.state.subagentsScheduled).toBe(1);
      expect(m.term.state.subagentsRunning).toBe(0);
      expect(m.term.el.querySelector('.term-subagents').textContent).toBe('1 subagent scheduled');
      await vi.advanceTimersByTimeAsync(3000);
      expect(rows(m.term)[0]).toContain('waking');
      expect(rows(m.term)[0]).not.toContain('0s');
    });

    it('shows paused as paused, in neither count', async () => {
      const m = withRoster([
        { id: 'a1', name: 'held', status: 'paused', started_at: at(-10), next_wake_at: at(60) },
      ]);
      await m.read();
      expect(rows(m.term)).toEqual(['‖heldpaused']);
      expect(m.term.state.subagentsRunning).toBe(0);
      expect(m.term.state.subagentsScheduled).toBe(0);
    });

    it('lingers a watched subagent for five seconds with how it ended', async () => {
      const m = withRoster([
        { id: 'a1', name: 'researcher', status: 'running', started_at: at(-5) },
      ]);
      await m.read();
      m.roster = [
        {
          id: 'a1',
          name: 'researcher',
          status: 'failed',
          started_at: at(-5),
          last_report: 'quota',
        },
      ];
      await m.read();
      expect(rows(m.term)).toEqual(['✗researcherfailedquota']);
      expect(m.term.el.querySelector('.term-agent').dataset.status).toBe('failed');
      // The count is about what is still going, not what is lingering.
      expect(m.term.el.querySelector('.term-subagents').hidden).toBe(true);
      await vi.advanceTimersByTimeAsync(5000);
      expect(bar(m.term).hidden).toBe(true);
    });

    // A roster that drops a running subagent said nothing about how it
    // ended; the bar doesn't make up a "done".
    it('drops a subagent that vanishes mid-run rather than lingering it', async () => {
      const m = withRoster([
        { id: 'a1', name: 'researcher', status: 'running', started_at: at(-5) },
      ]);
      await m.read();
      m.roster = [];
      await m.read();
      expect(bar(m.term).hidden).toBe(true);
    });

    it('holds three rows, the last pointing at /subagents, in start order', async () => {
      const m = withRoster(
        ['d', 'c', 'b', 'a'].map((name, i) => ({
          id: name,
          name,
          status: 'running',
          started_at: at(-10 * (i + 1)),
        }))
      );
      await m.read();
      expect(rows(m.term)).toEqual(['▶a40s', '▶b30s', '+ 2 more · /subagents']);
    });

    // OQ 2: a parked spatial panel gets one row, and the count stays.
    it('compact: one row, and a count when there is more than one', async () => {
      const m = withRoster([
        { id: 'a', name: 'a', status: 'running', started_at: at(-20) },
        { id: 'b', name: 'b', status: 'running', started_at: at(-10) },
      ]);
      await m.read();
      m.term.setCompact(true);
      expect(rows(m.term)).toEqual(['2 subagents · /subagents']);
      expect(m.term.el.querySelector('.term-subagents').textContent).toBe('2 subagents running');
      m.roster = [m.roster[0]];
      await m.read();
      expect(rows(m.term)).toEqual(['▶a20s']);
      m.term.setCompact(false);
      expect(rows(m.term)).toEqual(['▶a20s']);
    });

    it('draws the name and report as text', async () => {
      const m = withRoster([
        {
          id: 'a',
          name: '<img src=x>',
          status: 'running',
          started_at: at(-1),
          last_report: '<b>hi</b>',
        },
      ]);
      await m.read();
      expect(bar(m.term).querySelector('img, b')).toBeNull();
      expect(rows(m.term)[0]).toContain('<img src=x>');
    });
  });

  // v0.7 #43: the list that opens over the prompt on a leading `/`.
  describe('inline / autocomplete', () => {
    const prompt = (term) => term.el.querySelector('.term-prompt');
    const list = (term) => term.el.querySelector('.term-suggest');
    const items = (term) =>
      [...term.el.querySelectorAll('.term-suggest-item .term-suggest-cmd')].map(
        (n) => n.textContent
      );
    function type(term, text) {
      const el = prompt(term);
      el.value = text;
      el.dispatchEvent(new Event('input'));
    }
    function key(term, k, opts) {
      const e = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...opts });
      prompt(term).dispatchEvent(e);
      return e;
    }

    it('opens on a leading slash with the gated table, prefix matches first', () => {
      const { term } = mount({ features: { pause: true }, slashCommands: ['compact'] });
      type(term, '/');
      expect(list(term).hidden).toBe(false);
      // Every row is a command this terminal would dispatch.
      const names = term.commands.map((c) => '/' + c.name);
      items(term).forEach((n) => expect(names).toContain(n));

      type(term, '/co');
      // /continue and /compact start with it; /tools-ish fuzzy ones trail.
      expect(items(term).slice(0, 2).sort()).toEqual(['/compact', '/continue']);
      expect(prompt(term).getAttribute('aria-expanded')).toBe('true');
    });

    it('does not offer what the backend would refuse', () => {
      const { term } = mount({ features: { pause: false } });
      type(term, '/pau');
      expect(items(term)).not.toContain('/pause');
    });

    it('closes once there is a space, no match, or no leading slash', () => {
      const { term } = mount();
      type(term, '/he');
      expect(list(term).hidden).toBe(false);
      type(term, '/help ');
      expect(list(term).hidden).toBe(true);
      type(term, '/zzzzqqq');
      expect(list(term).hidden).toBe(true);
      type(term, 'hello /help');
      expect(list(term).hidden).toBe(true);
    });

    // Enter is still "send" unless you moved to a row.
    it('leaves Enter alone until a row is selected', async () => {
      const { term, client } = mount();
      const sent = [];
      client.inject = async (t) => sent.push(t);
      type(term, '/he');
      const e = key(term, 'Enter');
      expect(e.defaultPrevented).toBe(true); // the normal submit path
      expect(prompt(term).value).toBe('');
      expect(list(term).hidden).toBe(true);
      await flush();
    });

    it('Down selects, Enter accepts into the prompt without running it', () => {
      const { term, client } = mount();
      type(term, '/he');
      const first = items(term)[0];
      key(term, 'ArrowDown');
      const sel = term.el.querySelector('.term-suggest-item[aria-selected="true"]');
      expect(sel.querySelector('.term-suggest-cmd').textContent).toBe(first);
      expect(prompt(term).getAttribute('aria-activedescendant')).toBe(sel.id);
      key(term, 'Enter');
      expect(prompt(term).value).toBe(first + ' ');
      expect(list(term).hidden).toBe(true);
      expect(client.calls.map((c) => c.name)).not.toContain('inject');
    });

    it('Up wraps to the last row; Tab takes the first when none is selected', () => {
      const { term } = mount();
      type(term, '/');
      const all = items(term);
      key(term, 'ArrowUp');
      expect(
        term.el.querySelector('.term-suggest-item[aria-selected="true"] .term-suggest-cmd')
          .textContent
      ).toBe(all[all.length - 1]);
      type(term, '/he');
      const first = items(term)[0];
      const e = key(term, 'Tab');
      expect(e.defaultPrevented).toBe(true);
      expect(prompt(term).value).toBe(first + ' ');
    });

    // Esc is the spatial shell's "send this panel back". With the list
    // open, the first Esc only closes the list.
    it('Esc closes the list and goes no further; the next Esc is the shell’s', () => {
      const { term } = mount();
      const seen = [];
      const onKey = (e) => seen.push(e.key);
      document.addEventListener('keydown', onKey);
      try {
        type(term, '/he');
        key(term, 'Escape');
        expect(list(term).hidden).toBe(true);
        expect(seen).toEqual([]);
        // Typing on reopens it.
        type(term, '/hel');
        expect(list(term).hidden).toBe(false);
        key(term, 'Escape');
        key(term, 'Escape');
        expect(seen).toEqual(['Escape']);
      } finally {
        document.removeEventListener('keydown', onKey);
      }
    });

    it('a click on a row accepts it', () => {
      const { term } = mount();
      type(term, '/he');
      const row = term.el.querySelector('.term-suggest-item');
      const name = row.querySelector('.term-suggest-cmd').textContent;
      row.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
      expect(prompt(term).value).toBe(name + ' ');
    });

    it('closes when the prompt loses focus', () => {
      const { term } = mount();
      type(term, '/he');
      prompt(term).dispatchEvent(new Event('blur'));
      expect(list(term).hidden).toBe(true);
    });
  });

  // #93, spec v1.12.0. Until now "running" meant "this browser pressed
  // send": a mid-turn GET /status answered `idle` because the run loop
  // had no signal to read, so a session another operator was driving
  // looked idle in every surface we draw. The tests below are about the
  // two halves staying apart — what the server says is executing, and
  // what we dispatched — because the surfaces want different ones.
  describe('status truth', () => {
    // Replaces the stub's recorded getStatus with a counted one, so a
    // test can watch the chain without the reply changing under it.
    function polling(client, body) {
      const seen = { count: 0, body: body || { state: 'idle' } };
      client.getStatus = async () => {
        seen.count += 1;
        return seen.body;
      };
      return seen;
    }

    const inflight = (term) => term.el.querySelector('.term-inflight');

    it('asks once the stream attaches, because no frame will say this', async () => {
      const { term, client } = mount();
      const seen = polling(client, { state: 'running', turn_in_flight: true });
      client.conn('connected');
      await flush();
      expect(seen.count).toBe(1);
      // Running, and not by us: the pair the seam keeps unfolded.
      expect(term.state.running).toBe(true);
      expect(term.state.driving).toBe(false);
      expect(term.state.turnInFlight).toBe(true);
      expect(term.state.runState).toBe('running');
      expect(inflight(term).hidden).toBe(false);
    });

    // The version gate and the start of the chain are the same moment,
    // and it is not the socket opening: 'connected' fires on the open
    // and the capabilities frame is the first thing to arrive on it, so
    // a client asked at connect does not yet know what it is talking
    // to. Getting this wrong arms nothing and the poll silently never
    // happens — which is exactly how it first shipped.
    it('starts the chain when the version lands, not when the socket opens', async () => {
      const { client } = mount();
      const seen = polling(client);
      let known = false;
      client.protocolAtLeast = () => known;

      client.conn('connected');
      await flush();
      expect(seen.count).toBe(0);

      known = true;
      client.feed({ type: 'capabilities', data: { protocol_version: '1.12.0' } });
      await flush();
      expect(seen.count).toBe(1);
    });

    // The negotiated version, not the capabilities frame: a 1.11.0
    // daemon serves the route and answers 'idle' to every read of it,
    // which is a request per panel per ten seconds for no fact.
    it('does not poll a backend that cannot produce the answer', async () => {
      const { client } = mount();
      const seen = polling(client);
      client.protocolAtLeast = () => false;
      client.conn('connected');
      await flush();
      expect(seen.count).toBe(0);
    });

    it('stops asking when the stream drops, and when the panel closes', async () => {
      vi.useFakeTimers();
      try {
        const { term, client } = mount();
        const seen = polling(client);
        client.conn('connected');
        await vi.advanceTimersByTimeAsync(0);
        expect(seen.count).toBe(1);

        client.conn('disconnected');
        await vi.advanceTimersByTimeAsync(60000);
        expect(seen.count).toBe(1);

        client.conn('connected');
        await vi.advanceTimersByTimeAsync(0);
        expect(seen.count).toBe(2);
        term.destroy();
        await vi.advanceTimersByTimeAsync(60000);
        expect(seen.count).toBe(2);
      } finally {
        vi.useRealTimers();
      }
    });

    // Two cadences, and which one is running is recomputed from the
    // state at each tick rather than fixed when the chain was armed.
    it('slows down when nothing is moving and speeds up when it is', async () => {
      vi.useFakeTimers();
      try {
        const { term, client } = mount({ features: { pause: true } });
        const seen = polling(client);
        client.conn('connected');
        await vi.advanceTimersByTimeAsync(0);
        expect(seen.count).toBe(1);

        await vi.advanceTimersByTimeAsync(9000);
        expect(seen.count).toBe(1);
        await vi.advanceTimersByTimeAsync(1500);
        expect(seen.count).toBe(2);

        // Held with a turn behind the gate — the one window where the
        // answer is changing and somebody is waiting on it.
        seen.body = { state: 'paused', paused: true, turn_in_flight: true };
        await vi.advanceTimersByTimeAsync(10000);
        const settled = seen.count;
        await vi.advanceTimersByTimeAsync(3500);
        expect(seen.count).toBe(settled + 1);
        expect(term.state.paused).toBe(true);
        // Held is not a claim that nothing is running; that is the
        // whole reason the bool exists beside `state`.
        expect(term.state.running).toBe(true);
      } finally {
        vi.useRealTimers();
      }
    });

    // A caller that asks early replaces the wait rather than adding to
    // it. Two chains would double every panel's traffic and there is
    // nothing in the UI that would show it.
    it('keeps one chain when something asks for a read mid-wait', async () => {
      vi.useFakeTimers();
      try {
        const { term, client } = mount({ features: { pause: true } });
        const seen = polling(client);
        client.conn('connected');
        await vi.advanceTimersByTimeAsync(0);
        expect(seen.count).toBe(1);

        await vi.advanceTimersByTimeAsync(2000);
        await term.refreshStatus();
        expect(seen.count).toBe(2);

        // The original ten-second timer, had it survived, would fire in
        // here on top of the new one.
        await vi.advanceTimersByTimeAsync(9000);
        expect(seen.count).toBe(2);
        await vi.advanceTimersByTimeAsync(1500);
        expect(seen.count).toBe(3);
      } finally {
        vi.useRealTimers();
      }
    });

    // v0.7 #138: the live roster rides the same chain.
    it('reads the live roster on each tick', async () => {
      const { term, client } = mount();
      polling(client);
      const row = {
        id: 'a1',
        name: 'researcher',
        status: 'running',
        started_at: '2026-10-10T01:00:00Z',
      };
      client.listAgents = async () => [
        row,
        { ...row, id: 'a2', name: 'implementer', status: 'completed' },
      ];
      client.conn('connected');
      await flush();
      await flush();
      expect(term.state.agents.map((a) => a.name)).toEqual(['researcher', 'implementer']);
      expect(term.state.agentsActive).toBe(1);
    });

    // A running subagent's finish is announced by nothing but the next
    // read, so it puts the chain on its live rate.
    it('polls at the live rate while a subagent runs', async () => {
      vi.useFakeTimers();
      try {
        const { client } = mount();
        const seen = polling(client);
        let rows = [
          { id: 'a1', name: 'researcher', status: 'running', started_at: '2026-10-10T01:00:00Z' },
        ];
        client.listAgents = async () => rows;
        client.conn('connected');
        await vi.advanceTimersByTimeAsync(0);
        expect(seen.count).toBe(1);
        await vi.advanceTimersByTimeAsync(3500);
        expect(seen.count).toBe(2);
        await vi.advanceTimersByTimeAsync(3500);
        expect(seen.count).toBe(3);

        // The read that sees it finish is the one that slows the chain.
        rows = [{ ...rows[0], status: 'completed' }];
        await vi.advanceTimersByTimeAsync(3500);
        const settled = seen.count;
        expect(settled).toBe(4); // read at t=9 s, now t=10.5 s
        await vi.advanceTimersByTimeAsync(8000);
        expect(seen.count).toBe(settled);
        await vi.advanceTimersByTimeAsync(1000);
        expect(seen.count).toBe(settled + 1);
      } finally {
        vi.useRealTimers();
      }
    });

    it('stops asking for the roster on a 404, and says nothing', async () => {
      vi.useFakeTimers();
      try {
        const { term, client, text } = mount();
        const seen = polling(client);
        let asked = 0;
        client.listAgents = async () => {
          asked += 1;
          const e = new Error('GET /agents HTTP 404');
          e.status = 404;
          throw e;
        };
        client.conn('connected');
        await vi.advanceTimersByTimeAsync(0);
        expect(asked).toBe(1);
        await vi.advanceTimersByTimeAsync(10500);
        expect(seen.count).toBe(2);
        expect(asked).toBe(1);
        expect(term.state.agents).toBeNull();
        expect(text()).not.toContain('404');
      } finally {
        vi.useRealTimers();
      }
    });

    it('keeps asking for the roster after any other failure', async () => {
      vi.useFakeTimers();
      try {
        const { client } = mount();
        polling(client);
        let asked = 0;
        client.listAgents = async () => {
          asked += 1;
          throw new Error('network');
        };
        client.conn('connected');
        await vi.advanceTimersByTimeAsync(0);
        await vi.advanceTimersByTimeAsync(10500);
        expect(asked).toBe(2);
      } finally {
        vi.useRealTimers();
      }
    });

    it('says nothing in the transcript when a poll fails, and keeps asking', async () => {
      vi.useFakeTimers();
      try {
        const { client, text } = mount();
        let count = 0;
        client.getStatus = async () => {
          count += 1;
          throw new Error('status unavailable');
        };
        client.conn('connected');
        await vi.advanceTimersByTimeAsync(0);
        expect(count).toBe(1);
        expect(text()).not.toContain('status unavailable');
        await vi.advanceTimersByTimeAsync(10500);
        expect(count).toBe(2);
      } finally {
        vi.useRealTimers();
      }
    });

    // The fast half of the pair. The broadcaster folds turn_in_flight
    // into turn_state:'streaming' before the frame leaves, so a
    // streaming frame is the server saying a turn is executing — and it
    // arrives whoever started it.
    it('counts a streaming status-update as running, whoever started it', async () => {
      const { term, client } = mount();
      client.feed({ type: 'status-update', data: { turn_state: 'streaming' } });
      expect(term.state.turnState).toBe('streaming');
      expect(term.state.running).toBe(true);
      expect(term.state.driving).toBe(false);
      expect(inflight(term).hidden).toBe(false);

      client.feed({ type: 'status-update', data: { turn_state: 'idle' } });
      expect(term.state.running).toBe(false);
      expect(inflight(term).hidden).toBe(true);
    });

    // Not every producer retracts it. The 001 conformance capture is a
    // status-update saying 'streaming' and then a turn-complete, with
    // nothing after — and a panel that believed the last frame it was
    // given would claim to be working for the rest of the session.
    it('lets turn-complete end a turn no status-update came back to close', async () => {
      const { term, client } = mount();
      client.feed({ type: 'status-update', data: { turn_state: 'streaming' } });
      expect(term.state.running).toBe(true);

      client.feed({ type: 'turn-complete', data: { latency_ms: 120 } });
      expect(term.state.turnState).toBe('idle');
      expect(term.state.running).toBe(false);
      expect(inflight(term).hidden).toBe(true);
    });

    // The footer slot is for the turn you did not start. When you did,
    // the elapsed timer beside it already says so, at a resolution this
    // could not match.
    it('withholds the footer slot while this browser is the one driving', async () => {
      const { term, client } = mount();
      polling(client, { state: 'running', turn_in_flight: true });
      term.connection.setIsRunning(true);
      await term.refreshStatus();
      expect(term.state.running).toBe(true);
      expect(term.state.driving).toBe(true);
      expect(inflight(term).hidden).toBe(true);

      term.connection.setIsRunning(false);
      await term.refreshStatus();
      expect(inflight(term).hidden).toBe(false);
    });

    // Absent is not false, twice over: a 1.11.0 daemon sends neither
    // key and a 1.12.0 daemon omits both when nothing is running. What
    // it must never do is veto a turn this browser can see itself.
    it('does not let a silent poll contradict a turn we dispatched', async () => {
      const { term, client } = mount();
      polling(client, { state: 'idle' });
      term.connection.setIsRunning(true);
      await term.refreshStatus();
      expect(term.state.runState).toBe('idle');
      expect(term.state.turnInFlight).toBe(false);
      expect(term.state.running).toBe(true);
    });
  });

  // #94: absence means unknown, never none. Three reads that share
  // nothing but that rule — who approved a tool call, what a
  // specialist was granted, and whether a stop stopped anything.
  describe('absence means unknown', () => {
    describe('/perms', () => {
      it('renders the log and names who approved what', async () => {
        const { term, text } = mount();
        await term.submit('/perms');
        expect(text()).toContain('Permissions — mode ask');
        expect(text()).toContain('bash_exec git push');
        expect(text()).toContain('by ada@example.com');
      });

      // The row the daemon could not attribute. It says so; it does
      // not borrow the identity of whoever is reading.
      it('says unattributed for a row with no verified approver', async () => {
        const { term, text } = mount();
        await term.submit('/perms');
        expect(text()).toContain('unattributed');
        expect(text()).not.toContain('by alice@example.com');
      });

      // On a pre-1.10.0 backend every row would read "unattributed"
      // and mean nothing. Say it once, about the backend.
      it('drops per-row attribution on a backend that cannot attribute', async () => {
        const { term, client, text } = mount();
        client.protocolAtLeast = (v) => v !== '1.10.0';
        await term.submit('/perms');
        expect(text()).toContain('does not attribute approvals');
        expect(text()).not.toContain('unattributed');
        expect(text()).not.toContain('by ada@example.com');
      });

      it('reports a failed read rather than an empty log', async () => {
        const { term, client, text } = mount();
        client.getPerms = async () => {
          throw new Error('HTTP 501: no PermsProvider');
        };
        await term.submit('/perms');
        expect(text()).toContain('/perms failed');
      });
    });

    describe('/specialists', () => {
      it('summarizes the grant each specialist reports', async () => {
        const { term, text } = mount();
        await term.submit('/specialists');
        expect(text()).toContain('Specialists (2)');
        expect(text()).toContain('builtin 1');
      });

      // The missing key, which a 1.9.0 daemon sends for a specialist
      // with no grant of its own and every older one sends for all of
      // them.
      it('reports a specialist with no reported grant as unknown', async () => {
        const { term, text } = mount();
        await term.submit('/specialists');
        expect(text()).toContain('grant unknown');
        expect(text()).not.toContain('no tools of its own');
      });

      it('drills into one specialist’s grant, grouped by source', async () => {
        const { term, text } = mount();
        await term.submit('/specialists researcher');
        expect(text()).toContain('researcher — m-1 · sync/async');
        expect(text()).toContain('Read files');
      });
    });

    describe('/subagents stop', () => {
      it('says this call is what stopped it', async () => {
        const { term, client, text } = mount();
        await term.submit('/subagents stop researcher');
        expect(client.calls.at(-1)).toEqual({ name: 'stopSubagent', args: ['researcher'] });
        expect(text()).toContain('Stopped subagent "researcher"');
        expect(text()).toContain('ended as "stopped"');
      });

      // The case #897 was filed about. Through 1.11.0 this answered
      // `stopped: true` and the operator was told they had stopped
      // something that finished thirty seconds earlier.
      it('says so when the subagent had already finished', async () => {
        const { term, client, text } = mount();
        client.stopSubagent = async () => ({
          session: 's1',
          agent: 'implementer',
          stopped: false,
          status: 'completed',
        });
        await term.submit('/subagents stop implementer');
        expect(text()).toContain('had already finished before the stop arrived');
        expect(text()).toContain('ended as "completed"');
        expect(text()).not.toContain('Stopped subagent');
      });

      // A pre-1.12.0 daemon cannot tell the two apart, so neither do
      // we: the 200 still means "it is not running now", and that is
      // the only claim left worth making.
      it('claims only the post-condition on a backend that cannot tell', async () => {
        const { term, client, text } = mount();
        client.protocolAtLeast = (v) => v !== '1.12.0';
        client.stopSubagent = async () => ({ session: 's1', agent: 'researcher', stopped: true });
        await term.submit('/subagents stop researcher');
        expect(text()).toContain('is no longer running');
        expect(text()).not.toContain('Stopped subagent');
      });

      // One meaning, said in words: a typo, not a fault. The miss is still
      // reported — never a silent success — just without the HTTP line.
      it('surfaces a 404 as the miss it is, in words', async () => {
        const { term, client, text } = mount();
        client.stopSubagent = async () => {
          const e = new Error('POST /agents/ghost/stop → HTTP 404: no subagent named "ghost"');
          e.status = 404;
          throw e;
        };
        await term.submit('/subagents stop ghost');
        expect(text()).toContain('No subagent named "ghost" on this session.');
        expect(text()).toContain('/subagents lists the ones it has');
        expect(text()).not.toContain('HTTP 404');
      });

      // Anything else keeps the detail: an unexplained failure is where
      // the raw text earns its place.
      it('keeps the full detail for any other failure', async () => {
        const { term, client, text } = mount();
        client.stopSubagent = async () => {
          const e = new Error('POST /agents/researcher/stop → HTTP 500: manager unavailable');
          e.status = 500;
          throw e;
        };
        await term.submit('/subagents stop researcher');
        expect(text()).toContain('/subagents stop researcher failed');
        expect(text()).toContain('HTTP 500: manager unavailable');
      });

      it('asks for a name rather than stopping something at random', async () => {
        const { term, client, text } = mount();
        await term.submit('/subagents stop');
        expect(text()).toContain('Usage: /subagents stop <name>');
        expect(client.calls).toEqual([]);
      });
    });

    // The inline card, where the same question is asked about the
    // click that just happened. Reaching it means opening the prompt
    // stream, which is the terminal's second EventSource — stubbed
    // here, since jsdom has no real one and the frame is what matters.
    describe('the permission card', () => {
      async function prompted(over, frame, before) {
        const { term, client, text } = mount();
        if (before) before(client);
        globalThis.EventSource = class {
          addEventListener() {}
          close() {}
        };
        client.connect = async () => {};
        client.autoSelectSession = async () => ({ id: 's1' });
        load('attach-core/prompter.js');
        await term.connect();
        const pr = term.connection.getPrompter();
        pr.respond = typeof over === 'function' ? over : async () => over;
        pr.onPrompt(
          frame || { id: 'perms-1', kind: 'bash', tool: 'bash_exec', detail: 'rm -rf ./build' }
        );
        const card = term.el.querySelector('.perms-request');
        return { term, client, text, card };
      }

      const allowOnce = (card) =>
        [...card.querySelectorAll('button')].find((b) => b.textContent === 'ALLOW ONCE');

      it('records who the daemon attributed the decision to', async () => {
        const { card } = await prompted({ acknowledged: true, approver: 'ada@example.com' });
        allowOnce(card).click();
        await flush();
        expect(card.querySelector('.perms-outcome').textContent).toBe('allow-once');
        expect(card.querySelector('.perms-approver').textContent).toBe('by ada@example.com');
      });

      // Worth saying at the moment of clicking rather than during the
      // review that goes looking: this decision lands in the log with
      // nobody's name on it.
      it('says unattributed when the daemon verified nobody', async () => {
        const { card } = await prompted({ acknowledged: true });
        allowOnce(card).click();
        await flush();
        expect(card.querySelector('.perms-approver').textContent).toBe('unattributed');
      });

      // Never the current user. `whoami` is one call away and it would
      // be the wrong answer on any session with two people in it.
      it('does not fill the blank in with this browser’s identity', async () => {
        const { term, card } = await prompted({ acknowledged: true });
        await term.submit('/whoami');
        allowOnce(card).click();
        await flush();
        expect(card.querySelector('.perms-approver').textContent).not.toContain('alice');
      });

      it('adds nothing on a backend with no attribution to give', async () => {
        const { client, card } = await prompted({});
        client.protocolAtLeast = (v) => v !== '1.10.0';
        allowOnce(card).click();
        await flush();
        expect(card.querySelector('.perms-approver')).toBeNull();
      });

      // v0.6 #112 — the card records what was APPLIED (v1.17.0/v1.18.0),
      // quotes an escalating approver as the model it is, and says plainly
      // when an answer arrived too late to matter (v1.14.0).
      const button = (card, label) =>
        [...card.querySelectorAll('button')].find((b) => b.textContent === label);
      const gone = (status, body) => async () => {
        const e = new Error('POST /perms/respond → HTTP ' + status + ': ' + body);
        e.status = status;
        e.body = body;
        throw e;
      };

      it('replaces the click with the decision the daemon applied', async () => {
        const { card } = await prompted({
          acknowledged: true,
          approver: 'ada@example.com',
          decision: 'allow-once',
          downgraded: true,
        });
        button(card, 'ALLOW SESSION').click();
        await flush();
        expect(card.querySelector('.perms-outcome').textContent).toBe('allow-once');
        expect(card.querySelector('.perms-downgraded').textContent).toBe(
          'applied as allow-once (asked for allow-session-tool)'
        );
      });

      // Pre-1.17.0: no `decision` in the reply, and the daemon applied what
      // it was sent — so the click stands and nothing claims a downgrade.
      it('keeps the click when the reply names no decision', async () => {
        const { card } = await prompted({ acknowledged: true });
        button(card, 'ALLOW SESSION').click();
        await flush();
        expect(card.querySelector('.perms-outcome').textContent).toBe('allow-session-tool');
        expect(card.querySelector('.perms-downgraded')).toBeNull();
      });

      // v1.18.0: the approver model's reason is model output and steerable
      // by the call it judged. Quoted, attributed — and only the two
      // buttons the daemon will honour as asked.
      it('quotes an escalating approver and offers no grant wider than once', async () => {
        const { card } = await prompted(
          { acknowledged: true },
          {
            id: 'perms-2',
            kind: 'bash',
            tool: 'bash',
            detail: 'kubectl rollout restart deploy/api',
            approver_model: 'claude-sonnet-5-5',
            approver_reason: 'restarts production; the task did not ask for it',
          }
        );
        expect(card.querySelector('.perms-escalated-head').textContent).toContain(
          'approver model claude-sonnet-5-5'
        );
        expect(card.querySelector('blockquote.perms-escalated-reason').textContent).toBe(
          'restarts production; the task did not ask for it'
        );
        expect(card.querySelector('.perms-escalated-cite').textContent).toBe('— claude-sonnet-5-5');
        // No grant wider than once — the daemon would apply it as once.
        // A deny with a reason is still offered (v1.15.0), as core-agent's
        // own TUI offers y, n and r on such a prompt.
        const labels = [...card.querySelectorAll('button')].map((b) => b.textContent);
        expect(labels).toEqual(['DENY', 'ALLOW ONCE', 'DENY…']);
      });

      it('says a gone prompt was not taken, and which way it ended', async () => {
        let { card, text } = await prompted(
          gone(410, 'attach: approval arrived after the prompt expired; the action was not taken')
        );
        allowOnce(card).click();
        await flush();
        expect(card.querySelector('.perms-outcome').textContent).toBe('not taken');
        expect(text()).toContain('arrived after the prompt expired');
        expect(text()).toContain('raise approval_timeout');

        ({ card, text } = await prompted(
          gone(
            410,
            "attach: the prompt's turn ended before the approval arrived; the action was not taken"
          )
        ));
        allowOnce(card).click();
        await flush();
        expect(text()).toContain('turn ended before your answer arrived');
        expect(text()).toContain('Answering sooner would not have helped');

        ({ card, text } = await prompted(gone(404, 'no pending prompt with that id')));
        allowOnce(card).click();
        await flush();
        expect(text()).toContain('already answered, or was not issued by this session');
      });

      // v0.6 #113 (v1.15.0): deny with a reason the model reads.
      describe('deny with a reason', () => {
        let ask;
        afterEach(() => ask && ask.mockRestore());
        const sent = [];
        const recording = async (id, decision, opts) => {
          sent.push({ id, decision, opts });
          return { acknowledged: true, decision };
        };
        beforeEach(() => {
          sent.length = 0;
        });

        it('sends the reason, one line, and shows it on the card', async () => {
          ask = vi.spyOn(window, 'prompt').mockReturnValue('  restart   the\n canary first ');
          const { card } = await prompted(recording);
          button(card, 'DENY…').click();
          await flush();
          expect(sent).toEqual([
            { id: 'perms-1', decision: 'deny', opts: { reason: 'restart the canary first' } },
          ]);
          expect(card.querySelector('.perms-outcome').textContent).toBe('deny');
          expect(card.querySelector('.perms-reason').textContent).toBe(
            'reason: restart the canary first'
          );
        });

        // Cancel and an empty box send nothing: DENY is the button for a
        // deny without one, and the card stays answerable.
        it('sends nothing on cancel or an empty reason', async () => {
          const { card } = await prompted(recording);
          ask = vi.spyOn(window, 'prompt').mockReturnValue(null);
          button(card, 'DENY…').click();
          ask.mockReturnValue('   ');
          button(card, 'DENY…').click();
          await flush();
          expect(sent).toEqual([]);
          expect(button(card, 'ALLOW ONCE')).toBeTruthy();
        });

        it('refuses an over-long reason before sending it', async () => {
          ask = vi.spyOn(window, 'prompt').mockReturnValue('x'.repeat(501));
          const { card, text } = await prompted(recording);
          button(card, 'DENY…').click();
          await flush();
          expect(sent).toEqual([]);
          expect(text()).toContain('the limit is 500');
          expect(button(card, 'DENY')).toBeTruthy();
        });

        // A 400 leaves the prompt pending upstream, so the card must stay
        // answerable rather than claiming a deny that was never applied.
        it('puts the buttons back when the server refuses the request', async () => {
          ask = vi.spyOn(window, 'prompt').mockReturnValue('nope');
          const { card, text } = await prompted(async () => {
            const e = new Error('POST /perms/respond → HTTP 400: reason over the limit');
            e.status = 400;
            throw e;
          });
          button(card, 'DENY…').click();
          await flush();
          expect(text()).toContain('Not sent, and the prompt is still waiting');
          expect(button(card, 'ALLOW ONCE')).toBeTruthy();
          expect(card.dataset.resolved).toBeUndefined();
        });

        // A pre-1.15.0 daemon accepts the field and drops it. Offering it
        // there would be the UI claiming the model heard something.
        it('is not offered to a backend that would drop the reason', async () => {
          const { card } = await prompted(recording, null, (client) => {
            client.protocolAtLeast = (v) => v !== '1.15.0';
          });
          expect(button(card, 'DENY…')).toBeUndefined();
        });
      });

      // Before 1.14.0 a cut prompt said "never issued" with a 404; reading
      // that as anything specific would be guessing.
      it("reports an older backend's refusal as it came", async () => {
        const { client, card, text } = await prompted(
          gone(404, 'already responded, cancelled, or never issued')
        );
        client.protocolAtLeast = (v) => v !== '1.14.0';
        allowOnce(card).click();
        await flush();
        expect(text()).toContain('perms respond failed');
        expect(card.querySelector('.perms-outcome').textContent).toBe('allow-once');
      });
    });

    // v0.6 #113 (v1.16.0, v1.18.0): /perms mode.
    describe('/perms mode', () => {
      function withMode(over) {
        const m = mount();
        m.client.setPermMode = async (mode) => {
          m.client.calls.push({ name: 'setPermMode', args: [mode] });
          return { previous: 'ask', mode };
        };
        Object.assign(m.client, over || {});
        return m;
      }

      it('shows the mode and what the session can be set to', async () => {
        const { term, text } = withMode();
        await term.submit('/perms mode');
        expect(text()).toContain('Permission mode: ask.');
        // No settable_modes (pre-1.18.0): the four 1.16.0 modes stand in.
        expect(text()).toContain('ask, acceptEdits, plan, yolo');
      });

      it("offers exactly the server's settable_modes when it lists them", async () => {
        const { term, client, text } = withMode();
        client.getPerms = async () => ({ mode: 'ask', settable_modes: ['ask', 'auto', 'plan'] });
        await term.submit('/perms mode');
        expect(text()).toContain('can be set to: ask, auto, plan');
        await term.submit('/perms mode yolo');
        expect(text()).toContain('"yolo" is not a mode this session can be set to');
        expect(client.calls.map((c) => c.name)).not.toContain('setPermMode');
      });

      // The two facts a person would otherwise assume wrong: other tabs
      // don't hear about it, and a mid-turn change waits for the turn.
      it('switches the mode and says what that does and does not do', async () => {
        const { term, client, text } = withMode();
        await term.submit('/perms mode plan');
        expect(client.calls.find((c) => c.name === 'setPermMode').args).toEqual(['plan']);
        expect(text()).toContain('Permission mode: plan (was ask).');
        expect(text()).toContain('Other tabs and clients keep showing the old mode');
        expect(text()).toContain('a change made mid-turn takes effect when the turn ends');
      });

      // With the version known, a 404 has one meaning left.
      it('reads a 404 as "not yours"', async () => {
        const { term, text } = withMode({
          setPermMode: async () => {
            const e = new Error('HTTP 404');
            e.status = 404;
            throw e;
          },
        });
        await term.submit('/perms mode plan');
        expect(text()).toContain("only this session's owner, or a daemon admin");
      });

      it('says so on a backend too old to change it', async () => {
        const { term, client, text } = withMode();
        client.protocolAtLeast = (v) => v !== '1.16.0';
        await term.submit('/perms mode plan');
        expect(text()).toContain('cannot change the permission mode from here');
        expect(client.calls.map((c) => c.name)).not.toContain('setPermMode');
      });
    });
  });

  describe('core-agent v1.21–v1.22 & core-tui v0.32 sync', () => {
    it('renders non-terminal watchdog-alert events and suppresses cleared alerts', () => {
      const { term, client, text } = mount();
      client.feed({
        type: 'watchdog-alert',
        data: {
          signal: 'spend-without-progress',
          severity: 'warn',
          reason: 'spent $0.62 over 10 turns',
        },
        gen: client.sessionGen,
      });
      expect(term.session.get().lastWatchdogAlert.signal).toBe('spend-without-progress');
      const alertEl = term.out.querySelector('.watchdog-alert');
      expect(alertEl).not.toBeNull();
      expect(alertEl.dataset.severity).toBe('warn');
      expect(text()).toContain('watchdog alert · spend-without-progress · warn');
      expect(text()).toContain('spent $0.62 over 10 turns');

      client.feed({
        type: 'watchdog-alert',
        data: {
          signal: 'tools-without-text',
          severity: 'warn',
          cleared: true,
          reason: 'superseded by text',
        },
        gen: client.sessionGen,
      });
      expect(term.out.querySelectorAll('.watchdog-alert').length).toBe(1);
    });

    it('supports /guardrail reset +<usd> shorthand and /subagent alias', async () => {
      const { term, client, text } = mount({ features: { guardrails: true } });
      client.resetGuardrails = async (req) => {
        client.calls.push({ name: 'resetGuardrails', args: [req] });
        return { ok: true, reset: ['cost_ceiling'], message: 'Raised daily ceiling by $5.00.' };
      };
      await term.submit('/guardrail reset +5');
      expect(client.calls.find((c) => c.name === 'resetGuardrails').args).toEqual([
        { guardrail: undefined, additionalBudgetUsd: 5 },
      ]);
      expect(text()).toContain('Raised daily ceiling by $5.00.');

      client.listConfiguredSubagents = async () => {
        client.calls.push({ name: 'listConfiguredSubagents', args: [] });
        return [{ name: 'triage', model: 'flash', modes: ['async'], description: 'Triage alerts' }];
      };
      await term.submit('/sub');
      expect(client.calls.map((c) => c.name)).toContain('listConfiguredSubagents');
      expect(text()).toContain('triage');
    });

    it('clicking a subagent row in the running-subagents bar inspects its turn log (R-SUB-6)', async () => {
      const { term, client, text } = mount();
      client.listSessions = async () => [{ id: 's1', app: 'core-agent' }];
      client.listAgents = async () => [
        {
          id: 'a1',
          name: 'watcher',
          status: 'running',
          started_at: new Date().toISOString(),
          next_wake_at: '0001-01-01T00:00:00Z',
          last_report: 'checking pods',
        },
      ];
      client.getSubagentEvents = async (app, name) => {
        client.calls.push({ name: 'getSubagentEvents', args: [app, name] });
        return {
          events: [
            { seq: 1, event: { Author: 'assistant', Content: { parts: [{ text: 'hi' }] } } },
          ],
          next_since: 2,
          truncated: false,
        };
      };
      await term.refreshStatus();
      await Promise.resolve();
      const row = term.el.querySelector('.term-agent');
      expect(row).not.toBeNull();
      // Year-1 zero next_wake_at must not classify as scheduled.
      expect(row.dataset.scheduled).toBeUndefined();
      expect(row.getAttribute('role')).toBe('button');
      row.click();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      expect(client.calls.find((c) => c.name === 'getSubagentEvents').args).toEqual([
        'core-agent',
        'watcher',
      ]);
      expect(text()).toContain('Subagent "watcher"');
    });

    it('ends an in-flight active turn when a hold is abandoned (#379 parity)', async () => {
      const { term, client } = mount({ features: { pause: true } });
      client.inject = async () => ({ ok: true });
      const turnPromise = term.submit('check pods');
      await Promise.resolve();
      expect(term.connection.isRunning()).toBe(true);
      expect(term.connection.getActiveTurn()).not.toBeNull();

      // Simulate an abandon pause event arriving (even if poll already cleared paused).
      client.feed({
        type: 'pause',
        data: { state: 'resumed', mode: 'abandon' },
        gen: client.sessionGen,
      });
      const res = await turnPromise;
      expect(res).toEqual({ ok: false, canceled: true, error: 'turn canceled' });
      expect(term.connection.isRunning()).toBe(false);
      expect(term.connection.getActiveTurn()).toBeNull();
    });

    it('preserves server-advertised /subagent routing without shadowing it', async () => {
      const { term, client } = mount({ slashCommands: ['subagent'] });
      await term.submit('/subagent researcher investigate pods');
      const post = client.calls.find((c) => c.name === '_post');
      expect(post).toBeDefined();
      expect(post.args[0]).toContain('/slash/subagent');
      expect(client.calls.map((c) => c.name)).not.toContain('listConfiguredSubagents');
    });

    it('rejects non-positive or malformed /guardrails reset budgets locally', async () => {
      const { term, client, text } = mount({ features: { guardrails: true } });
      await term.submit('/guardrails reset +0');
      await term.submit('/guardrails reset -5');
      await term.submit('/guardrails reset cost_ceiling 5usd');
      expect(client.calls.map((c) => c.name)).not.toContain('resetGuardrails');
      expect(text()).toContain('Invalid budget "+0"');
      expect(text()).toContain('Invalid budget "-5"');
      expect(text()).toContain('Invalid budget "5usd"');
    });

    it('patches running-subagents rows in place across refreshes so DOM identity and focus survive', async () => {
      const { term, client } = mount();
      let report = 'step 1';
      client.listAgents = async () => [
        {
          id: 'a1',
          name: 'watcher',
          status: 'running',
          started_at: new Date().toISOString(),
          last_report: report,
        },
      ];
      await term.refreshStatus();
      await Promise.resolve();
      const firstRow = term.el.querySelector('.term-agent');
      firstRow.focus();
      expect(document.activeElement).toBe(firstRow);

      report = 'step 2';
      await term.refreshStatus();
      await Promise.resolve();
      const secondRow = term.el.querySelector('.term-agent');
      expect(secondRow).toBe(firstRow);
      expect(document.activeElement).toBe(firstRow);
      expect(secondRow.textContent).toContain('step 2');
    });

    it('does not let a delayed SSE abandon echo cancel a newly submitted turn', async () => {
      const { term, client } = mount({ features: { pause: true } });
      client.resume = async () => ({ resumed: true, mode: 'abandon' });
      client.inject = async () => ({ ok: true });
      await term.submit('/abandon');
      const newTurn = term.submit('next task');
      await Promise.resolve();
      expect(term.connection.isRunning()).toBe(true);

      // Delayed SSE echo of the earlier local abandon arrives after next task started.
      client.feed({
        type: 'pause',
        data: { state: 'resumed', mode: 'abandon' },
        gen: client.sessionGen,
      });
      expect(term.connection.isRunning()).toBe(true);
      expect(term.connection.getActiveTurn()).not.toBeNull();

      // Finish the new turn normally.
      client.feed({
        type: 'turn-complete',
        data: { model: 'gemini', tokens_in: 1, tokens_out: 1, latency_ms: 10 },
        gen: client.sessionGen,
      });
      await new Promise((r) => setTimeout(r, 150));
      const res = await newTurn;
      expect(res.ok).toBe(true);
    });
  });

  describe('slash menu completeness and per-turn inline footers', () => {
    const prompt = (term) => term.el.querySelector('.term-prompt');
    const items = (term) =>
      [...term.el.querySelectorAll('.term-suggest-item .term-suggest-cmd')].map(
        (n) => n.textContent
      );
    function type(term, text) {
      const el = prompt(term);
      el.value = text;
      el.dispatchEvent(new Event('input'));
    }

    it('lists every gated built-in, shell, and server-advertised command on bare / without truncating at 8', () => {
      const { term } = mount({
        features: { pause: true, guardrails: true, mcp: true, specialists: true },
        slashCommands: ['btw', 'compact', 'done', 'replan', 'subagent'],
        commands: [{ name: 'theme', usage: '/theme', help: 'Switch theme', run: () => {} }],
      });
      type(term, '/');
      const shown = items(term);
      expect(shown.length).toBe(term.commands.length);
      expect(shown.length).toBeGreaterThan(8);
      // Commands past index 8 in BUILTINS, shell commands, and server-advertised commands all appear.
      expect(shown).toContain('/model');
      expect(shown).toContain('/usage');
      expect(shown).toContain('/whoami');
      expect(shown).toContain('/theme');
      expect(shown).toContain('/btw');
      expect(shown).toContain('/compact');
      expect(shown).toContain('/done');
      expect(shown).toContain('/replan');
      expect(shown).toContain('/subagent');
    });

    it('refreshes an open / menu when capabilities arrive with new slash_commands', () => {
      const { term, client } = mount({ slashCommands: [] });
      type(term, '/');
      expect(items(term)).not.toContain('/compact');

      client.feed({
        type: 'capabilities',
        data: {
          protocol_version: '1.22.0',
          slash_commands: ['btw', 'compact'],
        },
        gen: client.sessionGen,
      });
      expect(items(term)).toContain('/btw');
      expect(items(term)).toContain('/compact');
    });

    it('renders model, cached tokens, and cost on live turn footers (both event orderings)', async () => {
      const { term, client } = mount();
      // Turn 1: usage-update arrives BEFORE turn-complete (core-agent default).
      client.feed({
        type: 'stream-chunk',
        data: { author: 'core_agent', text: 'first reply' },
        gen: client.sessionGen,
      });
      client.feed({
        type: 'usage-update',
        data: {
          tokens_in_total: 4000,
          tokens_out_total: 120,
          cost_usd_total: 0.0024,
          turns_total: 1,
          last_turn: {
            tokens_in: 4000,
            tokens_in_cached: 2500,
            tokens_out: 120,
            cost_usd: 0.0024,
            model: 'gemini-2.5-flash-002',
          },
        },
        gen: client.sessionGen,
      });
      client.feed({
        type: 'turn-complete',
        data: {
          model: 'gemini-2.5-flash',
          tokens_in: 4000,
          tokens_out: 120,
          latency_ms: 850,
        },
        gen: client.sessionGen,
      });
      await new Promise((r) => setTimeout(r, 450));

      const footers1 = term.el.querySelectorAll('.turn-footer');
      expect(footers1.length).toBe(1);
      expect(footers1[0].textContent).toContain('0.85s');
      expect(footers1[0].textContent).toContain('4000↑ / 120↓ tokens');
      expect(footers1[0].textContent).toContain('2500 cached');
      expect(footers1[0].textContent).toContain('$0.002400');
      // Served/billed model from usage-update.last_turn wins over requested turn-complete.model.
      expect(footers1[0].textContent).toContain('gemini-2.5-flash-002');

      // Turn 2: turn-complete arrives BEFORE usage-update (backfill path).
      client.feed({
        type: 'stream-chunk',
        data: { author: 'core_agent', text: 'second reply' },
        gen: client.sessionGen,
      });
      client.feed({
        type: 'turn-complete',
        data: {
          tokens_in: 500,
          tokens_out: 40,
          latency_ms: 420,
        },
        gen: client.sessionGen,
      });
      await new Promise((r) => setTimeout(r, 450));

      client.feed({
        type: 'usage-update',
        data: {
          tokens_in_total: 4500,
          tokens_out_total: 160,
          cost_usd_total: 0.003,
          turns_total: 2,
          last_turn: {
            tokens_in: 500,
            tokens_in_cached: 300,
            tokens_in_cache_write: 50,
            tokens_out: 40,
            cost_usd: 0.0006,
            model: 'claude-sonnet-4-5',
          },
        },
        gen: client.sessionGen,
      });

      const footers2 = term.el.querySelectorAll('.turn-footer');
      expect(footers2.length).toBe(2);
      expect(footers2[1].textContent).toContain('0.42s');
      expect(footers2[1].textContent).toContain('500↑ / 40↓ tokens');
      expect(footers2[1].textContent).toContain('300 cached');
      expect(footers2[1].textContent).toContain('50 cache-write');
      expect(footers2[1].textContent).toContain('$0.000600');
      expect(footers2[1].textContent).toContain('claude-sonnet-4-5');
    });

    it('renders a turn footer for replayed history turns carrying usage metadata without fabricating duration', () => {
      const { term, client } = mount();
      // Replayed turn 1: has usage metadata across two LLM steps.
      client.feed({
        type: 'stream-chunk',
        replay: true,
        ts: '2026-12-23T18:50:00Z',
        data: { author: 'user', text: '[Inbox]\n- check node\n\n---\n\n' },
        gen: client.sessionGen,
      });
      client.feed({
        type: 'turn-usage',
        replay: true,
        ts: '2026-12-23T18:50:05Z',
        data: {
          tokensIn: 1000,
          tokensInCached: 400,
          tokensOut: 50,
          costUSD: 0.0004,
          model: 'gemini-2.5-flash',
        },
        gen: client.sessionGen,
      });
      client.feed({
        type: 'stream-chunk',
        replay: true,
        ts: '2026-12-23T18:50:14Z',
        data: { author: 'core_agent', text: 'Node scaled down normally.' },
        gen: client.sessionGen,
      });
      client.feed({
        type: 'turn-usage',
        replay: true,
        ts: '2026-12-23T18:50:14Z',
        data: {
          tokensIn: 1500,
          tokensInCached: 900,
          tokensOut: 80,
          costUSD: 0.0006,
          model: 'gemini-2.5-flash',
        },
        gen: client.sessionGen,
      });
      // Replayed turn 2: no usage metadata -> must not fabricate a footer.
      client.feed({
        type: 'stream-chunk',
        replay: true,
        ts: '2026-12-23T18:55:21Z',
        data: { author: 'user', text: 'ping' },
        gen: client.sessionGen,
      });
      client.feed({
        type: 'stream-chunk',
        replay: true,
        ts: '2026-12-23T18:55:24Z',
        data: { author: 'core_agent', text: 'pong' },
        gen: client.sessionGen,
      });

      // Trigger history flush via a live frame.
      client.feed({
        type: 'stream-chunk',
        data: { author: 'core_agent', text: 'live' },
        gen: client.sessionGen,
      });

      const historyTurns = term.el.querySelectorAll('.replay-history .history-turn');
      expect(historyTurns.length).toBe(2);
      const footer1 = historyTurns[0].querySelector('.turn-footer');
      expect(footer1).not.toBeNull();
      expect(footer1.textContent).toContain('2500↑ / 130↓ tokens');
      expect(footer1.textContent).toContain('1300 cached');
      expect(footer1.textContent).toContain('$0.001000');
      expect(footer1.textContent).toContain('gemini-2.5-flash');
      expect(footer1.textContent).not.toMatch(/\d+\.\d{2}s/);

      expect(historyTurns[1].querySelector('.turn-footer')).toBeNull();
    });

    it('prevents mousedown on .term-suggest from blurring input and updates selection in place on Arrow keys', () => {
      const { term } = mount({ slashCommands: ['btw', 'compact'] });
      type(term, '/');
      const listbox = term.el.querySelector('.term-suggest');
      const ev = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
      listbox.dispatchEvent(ev);
      expect(ev.defaultPrevented).toBe(true);

      const firstNode = listbox.children[0];
      const secondNode = listbox.children[1];
      prompt(term).dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })
      );
      prompt(term).dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })
      );
      expect(listbox.children[0]).toBe(firstNode);
      expect(listbox.children[1]).toBe(secondNode);
      expect(secondNode.getAttribute('aria-selected')).toBe('true');
    });
  });
});
