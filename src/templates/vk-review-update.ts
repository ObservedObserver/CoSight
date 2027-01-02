// The card that offers a newer CoSight, follows the update and says how it ended. It sits in the notes rail above the
// composer, so it covers neither the picture nor anything being written. `vk update` does the work (scripts/update.mts).
import { msg } from './vk-review-i18n.mjs';
import { node } from './vk-review-dom.js';

interface Status {
  running: string | null; installed?: string | null; latest?: string | null; available?: boolean; dismissed?: boolean; restartNeeded?: boolean; notes?: string;
  state?: { phase: string; at?: string; from: string; to: string | null; restored?: boolean; error?: string; seen?: boolean } | null;
}
interface Host {
  /** The card goes before this element. */
  before: HTMLElement;
  /** The version's line in the menu, and the button that opens the menu. */
  row: HTMLElement; menu: HTMLElement;
  /** Playing or writing: an offer can wait. */
  occupied: () => boolean;
  /** Load the page again at the playhead with the draft kept. False when something on it would be lost. */
  reload: () => boolean;
}
const ROUTE = '/__vk/update', LOG = '.video-kit/update/log.txt';
const running = (s: Status) => !!s.state && !['done', 'failed'].includes(s.state.phase);

/** Which card a status calls for. `loaded` is the version that served this page. */
export function cardFor(s: Status, loaded: string | null, asked = false) {
  if (running(s)) return 'progress';
  if (s.running !== loaded) return 'reload';
  if (s.state?.phase === 'failed' && !s.state.seen) return 'failed';
  if (s.restartNeeded) return 'restart';
  if (s.state?.phase === 'done' && !s.state.seen && s.state.to === s.running) return 'done';
  return s.available && (asked || !s.dismissed) ? 'offer' : null;
}

export async function mountUpdate({ before, row, menu, occupied, reload }: Host) {
  const ask = async (action?: string): Promise<Status> => {
    const r = await window.vkFetch(ROUTE, { cache: 'no-store', signal: AbortSignal.timeout(20000),
      ...(action && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action }) }) });
    if (!/json/.test(r.headers.get('content-type') || '')) throw Object.assign(Error(), { gone: true });
    const answer = await r.json();
    if (!r.ok) throw Error(answer.error);
    return answer;
  };
  let status: Status;
  try { status = await ask(); } catch { return; }   // a server from before updates, or none
  const loaded = status.running;
  let asked = false, closed = '', shown = '', timer = 0, problem = '';

  const card = node('div'); card.id = 'update'; card.hidden = true; card.setAttribute('role', 'status');
  before.before(card);

  const button = (key: string, go: () => void, cls?: string) => { const b = node('button', msg(key), cls); b.type = 'button'; b.onclick = go; return b; };
  const notes = () => { const a = node('a', msg('update.notes')); a.href = status.notes!; a.target = '_blank'; a.rel = 'noopener'; return a; };
  const act = async (action: string) => {
    for (const b of card.querySelectorAll('button')) b.disabled = true;
    problem = '';
    try { status = await ask(action); if (action !== 'start') asked = false; }
    catch (e) { problem = e instanceof Error && e.message || msg('update.noAnswer'); }
    shown = ''; draw(); schedule();
  };
  const copy = (text: string) => button('update.copy', () => {
    navigator.clipboard.writeText(text).then(() => { const b = card.querySelector<HTMLElement>('.primary'); if (b) b.textContent = msg('update.copied'); },
      () => { const p = node('p', text, 'plain'); card.querySelector('.plain')?.remove(); card.append(p); });
  }, 'primary');

  const CARDS: Record<string, () => (Node | string)[]> = {
    offer: () => [node('b', msg('update.offer', status.latest)), node('p', msg('update.offerText', status.installed)), ...(problem ? [node('p', problem, 'problem')] : []),
      actions(button('update.now', () => act('start'), 'primary'), button('update.later', () => act('later')), button('update.skip', () => act('skip'), 'quiet'), notes())],
    progress: () => { const bar = node('div', null, 'busy'); bar.setAttribute('aria-hidden', 'true');
      return [node('b', status.state!.to ? msg('update.running', status.state!.to) : msg('update.runningAny')), node('p', msg('update.phase.' + status.state!.phase)), bar]; },
    done: () => { window.setTimeout(() => { if (shown.startsWith('done')) act('seen'); }, 12000);
      return [node('b', msg('update.done', status.running)), actions(notes(), button('update.close', () => act('seen'), 'quiet'))]; },
    failed: () => { const { from, to, error = '', restored } = status.state!;
      return [node('b', msg('update.failed')), node('p', restored ? msg('update.restored', from) : msg('update.broken')),
        actions(copy(msg(restored ? 'update.askRestored' : 'update.askBroken', from, to ?? '', error, LOG)), button('update.close', () => act('seen'), 'quiet'))]; },
    restart: () => [node('b', msg('update.restart', status.installed)), node('p', msg('update.restartText')),
      actions(copy(msg('update.askRestart', status.installed)), button('update.close', () => { closed = shown; draw(); }, 'quiet'))],
    reload: () => [node('b', msg('update.done', status.running)), node('p', msg('update.reloadText')), actions(button('update.reload', () => { if (!reload()) location.reload(); }, 'primary'))],
  };
  function actions(...items: Node[]) { const d = node('div', null, 'do'); d.append(...items); return d; }

  function draw() {
    drawRow();
    const kind = cardFor(status, loaded, asked), key = kind && [kind, status.state?.phase, status.state?.at, status.latest, status.installed].join();
    if (!kind || key === closed) { card.hidden = true; shown = ''; return; }
    if (key === shown) return;
    // An update followed on this page ends with the new page. Something unsaved here makes that a button instead.
    if (kind === 'reload' && (shown.startsWith('progress') || !occupied()) && reload()) return;
    if (card.hidden && !asked && ['offer', 'done', 'restart'].includes(kind) && occupied()) return;
    shown = key!;
    card.replaceChildren(...CARDS[kind]());
    card.hidden = false;
  }
  function drawRow() {
    const open = cardFor(status, loaded, true) === 'offer';
    const line = node(open ? 'button' : 'div', null, 'menu-item');
    line.append(node('span', 'CoSight ' + (status.running ?? '')), node('span', open ? msg('update.menu', status.latest) : status.latest && !status.available ? msg('update.newest') : '', 'meta'));
    if (open) line.onclick = () => { asked = true; shown = ''; draw(); menu.click(); card.querySelector<HTMLElement>('.primary')?.focus(); };
    if (row.textContent !== line.textContent || row.firstElementChild?.tagName !== line.tagName) row.replaceChildren(line);
    row.hidden = !status.running;
    menu.classList.toggle('news', open);
  }

  async function look() {
    if (!document.hidden) {
      try { status = await ask(); }
      catch { if (running(status)) status = { ...status, state: { ...status.state!, phase: 'restarting' } }; }   // it is away while it restarts
      draw();
    }
    schedule();
  }
  function schedule() { clearTimeout(timer); timer = window.setTimeout(look, running(status) ? 1000 : 60000); }
  window.setInterval(() => { if (card.hidden) draw(); }, 1500);   // an offer that waited for a pause
  draw(); schedule();
}
