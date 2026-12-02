/**
 * Page actions for Agent Spec + Angular. Each drives the feature its doc page teaches and checks the
 * effect the page promises; a missing effect calls ctx.fail, so a broken page fails its take
 * instead of passing quietly.
 */
import { type Page } from 'playwright';

import { type ActionContext, type PageActionHandler } from '../core/types';
import { runStandardAction, sendPrompt, waitForAgentResponseCompletion } from '../core/actions';
import { sleep } from '../core/overlays/cursor';
import { mark } from '../core/timeline';
import { attachImage } from './attach-image';
import { glideClick, glideTo } from '../core/glide-click';

async function settle(page: Page, msgCount: number, ctx: ActionContext, quietMs = 3000): Promise<void> {
  try {
    // Page `timeouts` (pages.config.ts) apply here too, not only in runStandardAction.
    await waitForAgentResponseCompletion(page, quietMs, msgCount, undefined, { startTimeoutMs: ctx.timeouts.replyStartMs, streamTimeoutMs: ctx.timeouts.replyStreamMs });
  } catch (e) {
    ctx.warn(`Reply did not complete cleanly: ${String(e).slice(0, 160)}`);
  }
}

/** Quickstart: the chat answers, but only on the harness backend + runtime (FINDINGS.md #1). */
export const runQuickstartAction: PageActionHandler = async (page, config, root, ctx) => {
  await runStandardAction(page, config, root, ctx);
};

/** Text of the last assistant message, optionally inside a scope selector (shared by the pages below). */
const lastReply = async (page: Page, scope?: string) =>
  ((await page.locator(scope ? scope + ' copilot-chat-assistant-message' : 'copilot-chat-assistant-message').last().innerText().catch(() => '')) || '').trim();

/** Frontend Tools: change_background must change the gradient behind the chat. */
export const runFrontendToolsAction: PageActionHandler = async (page, config, _root, ctx) => {
  const host = page.locator('[data-testid="background-host"]').first();
  const before = await host.evaluate((el) => (el as HTMLElement).style.background).catch(() => '');
  const msgCount = await sendPrompt(page, config.prompt, { timeoutMs: 15000 });
  const changed = await page
    .waitForFunction(
      (prev) => (document.querySelector('[data-testid="background-host"]') as HTMLElement | null)?.style.background !== prev,
      before,
      { timeout: 90000 },
    )
    .then(() => true)
    .catch(() => false);
  await settle(page, msgCount, ctx);
  if (!changed) ctx.fail('change_background never ran: the background did not change.');
  await sleep(1500);
};

/** Components as Tools: show_incident must render the incident card with the id. */
export const runToolBasedAction: PageActionHandler = async (page, config, _root, ctx) => {
  const msgCount = await sendPrompt(page, config.prompt, { timeoutMs: 15000 });
  const card = page.locator('app-incident-card article').last();
  const shown = await card.waitFor({ state: 'visible', timeout: 90000 }).then(() => true).catch(() => false);
  await settle(page, msgCount, ctx);
  if (!shown) {
    ctx.fail('show_incident never rendered the incident card.');
    return;
  }
  const text = (await card.innerText().catch(() => '')) || '';
  if (!/INC-4711/i.test(text)) ctx.fail(`The incident card rendered without the id: "${text.slice(0, 80)}"`);
  await glideTo(page, card, 2500);
};

/**
 * Tool Call Rendering: the weather card must show the city and the tool result. The page's
 * handler fetches /api/weather, which the page never provides: ng serve answers with index.html.
 */
export const runToolRenderingAction: PageActionHandler = async (page, config, _root, ctx) => {
  const msgCount = await sendPrompt(page, config.prompt, { timeoutMs: 15000 });
  const card = page.locator('app-weather-card article').last();
  const shown = await card.waitFor({ state: 'visible', timeout: 90000 }).then(() => true).catch(() => false);
  await settle(page, msgCount, ctx);
  if (!shown) {
    mark('error');
    ctx.fail('The weather card never reached "complete": getWeather did not render.');
    return;
  }
  const result = ((await card.locator('p').innerText().catch(() => '')) || '').trim();
  await glideTo(page, card, 2500);
  // ✅ + Note: /api/weather is the reader's own placeholder endpoint; the card rendering is the feature.
  if (!result || /<!doctype html|<html/i.test(result)) ctx.warn(`Card rendered; tool result is not weather ("${result.slice(0, 60)}"): /api/weather is a placeholder the page doesn't provide.`);
  await sleep(1500);
};

/** Observed facts for a failure text: which runtime URLs the page called and what its /info says (no secrets). */
async function runtimeInfo(page: Page): Promise<string> {
  const urls = await page
    .evaluate(() => [...new Set(performance.getEntriesByType('resource').map((e) => e.name).filter((u) => /:861\d\//.test(u)).map((u) => u.replace(/\?.*$/, '')))])
    .catch(() => [] as string[]);
  const base = (urls.find((u) => /\/api\/copilotkit/.test(u)) ?? '').replace(/(\/api\/copilotkit).*$/, '$1');
  let info = '';
  if (base) {
    info = await page
      .evaluate(async (u) => {
        try {
          const r = await fetch(`${u}/info`);
          const j: any = await r.json().catch(() => ({}));
          const pick = { status: r.status, audioFileTranscriptionEnabled: j.audioFileTranscriptionEnabled, threadEndpoints: j.threadEndpoints, a2ui: j.a2ui, mcpApps: j.mcpApps ?? j.mcpServers, agents: Object.keys(j.agents ?? {}) };
          return JSON.stringify(pick);
        } catch (e) { return `info fetch failed: ${String(e)}`; }
      }, base)
      .catch(() => '');
  }
  return `Runtime calls: ${urls.slice(0, 6).join(', ') || 'none'}; ${base || 'runtime'}/info: ${info || 'n/a'}`;
}

/** A2UI: ask for a catalog component; A2UI stays off without the never-defined catalog. */
export const runA2uiAction: PageActionHandler = async (page, config, _root, ctx) => {
  const msgCount = await sendPrompt(page, config.prompt, { timeoutMs: 15000 });
  await settle(page, msgCount, ctx);
  const surface = page.locator('copilot-a2ui-surface, copilot-a2ui-activity-renderer, copilot-a2ui-tool-renderer');
  const rendered = await surface.first().waitFor({ state: 'visible', timeout: 8000 }).then(() => true).catch(() => false);
  const reply = await lastReply(page);
  if (reply) await glideTo(page, page.locator('copilot-chat-assistant-message').last(), 2500);
  if (!rendered) mark('error');
  await sleep(1500);
  if (!rendered) ctx.fail(`No A2UI surface rendered; the agent's reply text: "${reply.slice(0, 120)}". ${await runtimeInfo(page)}`);
};

/** MCP Apps: provideMCPApps() alone; the page gives no MCP server, so no app resource can come back. */
export const runMcpAppsAction: PageActionHandler = async (page, config, _root, ctx) => {
  const msgCount = await sendPrompt(page, config.prompt, { timeoutMs: 15000 });
  await settle(page, msgCount, ctx);
  const app = page.locator('copilot-mcp-apps-activity-renderer, copilot-mcp-apps-widget');
  const rendered = await app.first().waitFor({ state: 'visible', timeout: 8000 }).then(() => true).catch(() => false);
  const reply = await lastReply(page);
  if (reply) await glideTo(page, page.locator('copilot-chat-assistant-message').last(), 2500);
  if (!rendered) mark('error');
  await sleep(1500);
  if (!rendered) ctx.fail(`No MCP app rendered; the agent's reply text: "${reply.slice(0, 120)}". ${await runtimeInfo(page)}`);
};

/** Open Generative UI: the sandboxed iframe must render; clicking a button calls setDashboardFilter. */
export const runOpenGenUiAction: PageActionHandler = async (page, config, _root, ctx) => {
  const msgCount = await sendPrompt(page, config.prompt, { timeoutMs: 15000 });
  const sel = '[data-testid="open-generative-ui-final-sandbox"]';
  const frame = page.locator(sel).last();
  // 75 s: under the 90 s freeze limit
  const shown = await frame.waitFor({ state: 'visible', timeout: 75000 }).then(() => true).catch(() => false);
  await settle(page, msgCount, ctx, 5000);
  if (!shown) {
    mark('error');
    ctx.fail(`No sandboxed UI rendered: "${(await lastReply(page)).slice(0, 120)}"`);
    return;
  }
  await glideTo(page, frame, 2000);
  const btn = page.frameLocator(sel).last().getByRole('button', { name: /open/i }).first();
  const clicked = await btn.click({ timeout: 10000 }).then(() => true).catch(() => false);
  await sleep(2000);
  const filter = await page.evaluate(() => sessionStorage.getItem('dashboard-filter')).catch(() => null);
  if (!clicked) ctx.warn('Could not click the Open button inside the sandbox.');
  else if (!filter) ctx.fail('Clicking a sandbox button never called setDashboardFilter (sessionStorage dashboard-filter is empty).');
};

export const runPrebuiltAction: PageActionHandler = async (page, config, _root, ctx) => {
  const inline = 'app-support-chat';
  const msgCount = await sendPrompt(page, config.prompt, { timeoutMs: 15000, inputSelector: `${inline} textarea` });
  await settle(page, msgCount, ctx);
  if (!(await lastReply(page, inline)).trim()) ctx.fail('The inline chat (agentId="support") never replied.');
  await sleep(1000);
  mark('click', 'popup launcher');
  const launcher = page.locator('copilot-popup button[aria-label="Open Copilot chat"]').first();
  if ((await launcher.count()) === 0) {
    ctx.fail('No popup launcher button rendered.');
    return;
  }
  await glideClick(page, launcher).catch(async () => launcher.click({ force: true }));
  await sleep(1500);
  const open = await page.locator('copilot-popup [role="dialog"]').first().isVisible().catch(() => false);
  const sidebarOpen = await page.getByText('Workspace assistant').first().isVisible().catch(() => false);
  if (!open) {
    mark('error', sidebarOpen ? 'the sidebar opened instead of the popup' : 'popup did not open');
    await sleep(2000);
    // Level-3 minor note (FINDINGS.md minor notes).
    ctx.warn(sidebarOpen ? 'Clicking the popup launcher opened the sidebar, not the popup: both launchers sit on the same bottom-right spot.' : 'Clicking the popup launcher did not open the popup.');
    return;
  }
  const before = await page.locator('copilot-popup copilot-chat-assistant-message').count();
  await sendPrompt(page, 'Say hi from the popup in one short sentence.', { timeoutMs: 15000, inputSelector: 'copilot-popup textarea' });
  await page
    .waitForFunction((n) => document.querySelectorAll('copilot-popup copilot-chat-assistant-message').length > n, before, { timeout: 60000 })
    .catch(() => {});
  await sleep(3000);
  const popupReply = (await lastReply(page, 'copilot-popup')).trim();
  if (!popupReply) ctx.fail('The popup opened but the message got no reply in the popup.');
  else await glideTo(page, page.locator('copilot-popup copilot-chat-assistant-message').last(), 2000);
};

/** Multimodal attachments: attach the chart image, ask about it, the reply reads it. */
export const runAttachmentsAction: PageActionHandler = async (page, config, root, ctx) => {
  await attachImage(page, root);
  const msgCount = await sendPrompt(page, config.prompt, { timeoutMs: 15000 });
  await settle(page, msgCount, ctx);
  const reply = await lastReply(page);
  if (!/quarterly|revenue|q4|300/i.test(reply)) ctx.fail(`The agent did not read the attached chart: "${reply.slice(0, 160)}"`);
  await glideTo(page, page.locator('copilot-chat-assistant-message').last(), 2500);
};

/**
 * Voice: the demo uses the real mic. The take's browser plays `fakeMicWav` (pages.config.ts) as the
 * microphone; click Transcribe, let the prompt play, click Finish, the runtime's transcription
 * service fills the composer, then send it and wait for the reply.
 */
export const runVoicePageAction: PageActionHandler = async (page, config, _root, ctx) => {
  const startBtn = page.locator('copilot-chat-input button[aria-label="Transcribe"]').first();
  const finishBtn = page.locator('copilot-chat-input button[aria-label="Finish"]').first();
  const input = page.locator('copilot-chat-input textarea').first();
  const hasMic = await startBtn.waitFor({ state: 'visible', timeout: 30000 }).then(() => true, () => false);
  if (!hasMic) {
    mark('error', 'no mic button in the composer');
    ctx.fail(`No mic button in the composer. ${await runtimeInfo(page)}`);
    return;
  }
  const msgCount = await page.locator('copilot-chat-assistant-message').count();
  await glideClick(page, startBtn);
  mark('action', 'mic on: speaking the prompt');
  await finishBtn.waitFor({ state: 'visible', timeout: 10000 }).catch(() => {});
  await sleep(5500); // the wav: 0.3 s lead-in, ~3.7 s of speech, then silence
  await glideClick(page, finishBtn);
  mark('action', 'mic off: transcribing');
  let text = '';
  const until = Date.now() + 45000;
  while (Date.now() < until && !text) {
    text = (await input.inputValue().catch(() => '')).trim();
    if (!text) await sleep(500);
  }
  console.log(`   🎙️ Transcribed: "${text}"`);
  if (!text) {
    mark('error', 'transcription left the composer empty');
    ctx.fail(`Nothing was transcribed into the composer. ${await runtimeInfo(page)}`);
    return;
  }
  await glideTo(page, input, 1500);
  await page.keyboard.press('Enter');
  await settle(page, msgCount, ctx);
  const reply = (await page.locator('copilot-chat-assistant-message').last().innerText().catch(() => '')) || '';
  console.log(`   💬 Reply: "${reply.slice(0, 200)}"`);
  if (!reply.trim()) ctx.fail(`No reply to the transcribed prompt "${text}".`);
  await glideTo(page, page.locator('copilot-chat-assistant-message').last(), 2500);
};

/** CSS customization: user bubble blue (#2563eb), assistant bubble pale blue (#eff6ff). */
export const runCssAction: PageActionHandler = async (page, config, _root, ctx) => {
  const msgCount = await sendPrompt(page, config.prompt, { timeoutMs: 15000 });
  await settle(page, msgCount, ctx);
  const bg = (sel: string) =>
    page.locator(sel).last().evaluate((el) => getComputedStyle(el).backgroundColor).catch(() => '');
  const user = await bg('.support-chat .copilotKitUserMessage');
  const assistant = await bg('.support-chat .copilotKitAssistantMessage');
  ctx.warn(`Computed backgrounds: user ${user}, assistant ${assistant}`);
  if (user !== 'rgb(37, 99, 235)') ctx.fail(`The user message is not restyled: background ${user || 'element missing'}`);
  if (assistant !== 'rgb(239, 246, 255)') ctx.fail(`The assistant message is not restyled: background ${assistant || 'element missing'}`);
  await glideTo(page, page.locator('copilot-chat-assistant-message').last(), 2500);
  await sleep(3000); // hold on the styled reply so the clip doesn't stop mid-glide
};

/** Slots: every assistant reply renders through the custom component ("Assistant" label). */
export const runSlotsAction: PageActionHandler = async (page, config, _root, ctx) => {
  const msgCount = await sendPrompt(page, config.prompt, { timeoutMs: 15000 });
  await page.locator('app-custom-assistant-message').first().waitFor({ state: 'visible', timeout: 60000 }).catch(() => {});
  await settle(page, msgCount, ctx);
  await sleep(2000);
  const custom = page.locator('app-custom-assistant-message');
  const text = (await custom.last().innerText().catch(() => '')).trim();
  ctx.warn(`Custom message text: ${text.slice(0, 160)}`);
  if ((await custom.count()) === 0 || !/Assistant/.test(text)) ctx.fail('The reply did not render through CustomAssistantMessageComponent.');
  else if (text.replace(/^Assistant\s*/, '').trim() === '') ctx.fail('The custom assistant message rendered with no content.');
  else await glideTo(page, custom.last(), 2500);
};

/** Threads Drawer: the drawer lists the conversation next to the chat. */
export const runThreadsDrawerAction: PageActionHandler = async (page, config, _root, ctx) => {
  const msgCount = await sendPrompt(page, config.prompt, { timeoutMs: 15000 });
  await settle(page, msgCount, ctx);
  await sleep(3000);
  const drawer = page.locator('copilot-threads-drawer').first();
  // The drawer is a web component (shadow DOM) that may start collapsed behind a launcher: open it like a reader would.
  const opener = drawer.getByRole('button', { name: /open.*(thread|drawer|conversation)/i }).first();
  if (await opener.isVisible().catch(() => false)) {
    await glideClick(page, opener).catch(async () => opener.click({ force: true }).catch(() => {}));
    await sleep(2000);
  }
  // String body (not a closure): tsx's __name helper does not exist in the browser.
  const text = (
    await drawer
      .evaluate((el) => new Function('el', "const w=(n)=>n.nodeType===3?(n.textContent||''):[...((n.shadowRoot&&n.shadowRoot.childNodes)||[]),...n.childNodes].map(w).join(' ');return w(el);")(el) as string)
      .catch((e) => `evaluate failed: ${String(e).slice(0, 80)}`)
  ).replace(/\s+/g, ' ').trim();
  await glideTo(page, drawer, 2500);
  ctx.warn(`Drawer text: ${text.slice(0, 300).replace(/\s+/g, ' ')}`);
  const empty = !text || text.startsWith('evaluate failed');
  if (empty) mark('error', 'drawer renders empty: no list, no locked state');
  if (empty) ctx.fail(`CopilotThreadsDrawer renders an empty panel: no thread list and no locked state. ${await runtimeInfo(page)}`);
};

/** Headless Threads: the injectThreads list shows the conversation. */
export const runHeadlessThreadsAction: PageActionHandler = async (page, config, _root, ctx) => {
  const msgCount = await sendPrompt(page, config.prompt, { timeoutMs: 15000 });
  await settle(page, msgCount, ctx);
  await sleep(3000);
  const list = page.locator('app-thread-list').first();
  const text = (await list.innerText().catch(() => '')).trim();
  await glideTo(page, list, 2500);
  ctx.warn(`Thread list text: ${text.slice(0, 300).replace(/\s+/g, ' ')}`);
  const hasThread = (await list.locator('button').count()) > 1;
  if (!hasThread) mark('error', 'thread list stays empty after a conversation');
  if (!hasThread) ctx.fail(`injectThreads lists no conversation after a chat on agent "support": only the New conversation button. ${await runtimeInfo(page)}`);
};

/** Ends a take: fail it if the check failed. */
function finish(ctx: ActionContext, failure?: string): void {
  if (failure) mark('error');
  if (failure) ctx.fail(failure);
}

/** Shared State: click "Mark high priority" (agent.setState), ask the agent; the page says it answers "high". */
export const runSharedStatePageAction: PageActionHandler = async (page, config, _root, ctx) => {
  await glideClick(page, page.getByRole('button', { name: 'Mark high priority' }).first());
  await sleep(1500);
  const shown = await page.getByText('Priority: high').first().isVisible().catch(() => false);
  const msgCount = await sendPrompt(page, config.prompt, { timeoutMs: 15000 });
  await settle(page, msgCount, ctx);
  const reply = await lastReply(page);
  await glideTo(page, page.locator('copilot-chat-assistant-message').last(), 2500);
  finish(ctx,
    !shown ? 'The panel never showed "Priority: high" after the click.'
    : !/\bhigh\b/i.test(reply) ? `The agent did not answer "high" after agent.setState: "${reply.slice(0, 160)}"` : undefined);
};

/** Agent Read-Only Context: click "Use London time", ask; the agent should see Ada, Europe/London, record-42. */
export const runAgentReadonlyAction: PageActionHandler = async (page, config, _root, ctx) => {
  await glideClick(page, page.getByRole('button', { name: 'Use London time' }).first());
  await sleep(1500);
  const msgCount = await sendPrompt(page, config.prompt, { timeoutMs: 15000 });
  await settle(page, msgCount, ctx);
  const reply = await lastReply(page);
  await glideTo(page, page.locator('copilot-chat-assistant-message').last(), 2500);
  const ok = /ada/i.test(reply) && /london/i.test(reply);
  if (ok && !/record-42/i.test(reply)) ctx.warn(`Reply did not name the selected record: "${reply.slice(0, 160)}"`);
  finish(ctx, ok ? undefined : `The agent never saw the app context (Ada, Europe/London): "${reply.slice(0, 160)}"`);
};

/** HITL Overview: approval card appears in chat, Approve, the run continues. */
export const runHitlPageAction: PageActionHandler = async (page, config, _root, ctx) => {
  const msgCount = await sendPrompt(page, config.prompt, { timeoutMs: 15000 });
  const card = page.locator('app-approval-card').last();
  const shown = await card.waitFor({ state: 'visible', timeout: 90000 }).then(() => true).catch(() => false);
  let resumed = false;
  let decisionLost = '';
  if (shown) {
    await glideTo(page, card, 2000);
    await glideClick(page, card.getByRole('button', { name: 'Approve' }));
    await settle(page, msgCount, ctx, 5000);
    resumed = (await card.getByRole('button', { name: 'Approve' }).count()) === 0 && (await lastReply(page)).length > 0;
    const r = await lastReply(page);
    if (resumed && !/approved/i.test(r)) { resumed = false; decisionLost = r.slice(0, 160); }
    await sleep(1500);
  }
  finish(ctx,
    !shown ? 'The approval card never appeared: requestApproval was not called.'
    : decisionLost ? `After Approve the agent never got { approved: true }: "${decisionLost}"` : !resumed ? 'After Approve the run did not continue.' : undefined);
};

/** useInterrupt / Headless Interrupts: the interrupt UI appears above the chat; resolve it; the run resumes. */
export const runInterruptAction: PageActionHandler = async (page, config, _root, ctx) => {
  const msgCount = await sendPrompt(page, config.prompt, { timeoutMs: 15000 });
  let decisionLost = '';
  const host = page.locator(config.id === 'use-interrupt' ? 'app-interrupt-panel section' : 'app-ticket-approval section').first();
  const shown = await host.waitFor({ state: 'visible', timeout: 90000 }).then(() => true).catch(() => false);
  let resumed = false;
  if (shown) {
    await glideTo(page, host, 2000);
    const choice = host.getByRole('button').filter({ hasNotText: 'Cancel' });
    const hasChoice = (await choice.count()) > 0;
    if (config.id === 'use-interrupt' && !hasChoice) ctx.warn('The panel shows no choices (only Cancel): event.value has no title/choices.');
    const btn = config.id === 'use-interrupt' ? (hasChoice ? choice.first() : host.getByRole('button', { name: 'Cancel' })) : host.getByRole('button', { name: 'Approve' });
    await glideClick(page, btn);
    const gone = await host.waitFor({ state: 'hidden', timeout: 30000 }).then(() => true).catch(() => false);
    await settle(page, msgCount, ctx, 5000);
    resumed = gone && (await lastReply(page)).length > 0;
    const r = await lastReply(page);
    if (resumed && !/\bapprov|cancel|declin|reject|ship|\bhold\b/i.test(r)) decisionLost = r.slice(0, 160);
    if (resumed) await glideTo(page, page.locator('copilot-chat-assistant-message').last(), 2500);
  }
  finish(ctx,
    !shown ? 'No interrupt UI appeared: the agent never paused.'
    : !resumed ? 'Resolving the interrupt did not resume the run.'
    : decisionLost ? `The run resumed but the agent never saw the decision: "${decisionLost}"` : undefined);
};

/** WebMCP: the CopilotKit agent calls searchOrders; also note whether document.modelContext exists. */
export const runWebmcpAction: PageActionHandler = async (page, config, _root, ctx) => {
  const hasMc = await page.evaluate(() => 'modelContext' in document).catch(() => false);
  if (!hasMc) ctx.warn('document.modelContext is not available in this browser (WebMCP needs the Chrome flag / origin trial); the mirror is not observable in the take.');
  const msgCount = await sendPrompt(page, config.prompt, { timeoutMs: 15000 });
  await settle(page, msgCount, ctx);
  const reply = await lastReply(page);
  await glideTo(page, page.locator('copilot-chat-assistant-message').last(), 2500);
  const calls = await page.evaluate(() => (window as unknown as { __searchOrdersCalls?: string[] }).__searchOrdersCalls ?? []).catch(() => [] as string[]);
  if (calls.length) ctx.warn(`searchOrders handler ran with: ${calls.join(', ')}`);
  // The WebMCP feature is the browser-agent path; the CopilotKit agent path is the Frontend Tools page's.
  if (!calls.length) ctx.fail("searchOrders was never called.");
  else if (!/ORD-1001/i.test(reply)) ctx.warn(`searchOrders ran but its result never reached the reply: "${reply.slice(0, 160)}"`);
  finish(ctx);
};
