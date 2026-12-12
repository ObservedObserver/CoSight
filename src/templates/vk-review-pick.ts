import type { Director } from '../types/review.js';
import type { Region } from '../types/review.js';
import { msg } from './vk-review-i18n.mjs';
// Keep all marks on the review page. Only hit-testing uses the film's native coordinate system.
const css = `
.vkp-overlay { position: absolute; inset: 0; z-index: 11; cursor: crosshair; touch-action: none; user-select: none; outline: none; }
.vkp-hint { position: absolute; z-index: 1; top: 8px; left: 50%; transform: translateX(-50%); pointer-events: none;
  padding: 3px 9px; border-radius: 999px; background: rgba(8,9,10,.82); color: #f7f8f8; font: 12px/1.6 var(--sans, sans-serif); white-space: nowrap; }
.vkp-outline { position: absolute; z-index: 10; pointer-events: none; box-sizing: border-box;
  border: 1.5px solid rgba(247,248,248,.9); box-shadow: 0 0 0 1px rgba(0,0,0,.85); }
`;

const clamp = (v: number, max = 1) => Math.min(max, Math.max(0, v));
const round4 = (v: number) => Math.round(v * 10000) / 10000;
function rect(left: number, top: number, right: number, bottom: number) {
    const x = round4(clamp(left)), y = round4(clamp(top));
    return { x, y, w: round4(clamp(right) - x), h: round4(clamp(bottom) - y) };
}
function paint(mark: HTMLElement, r?: Region | null) {
    mark.hidden = !r;
    if (r) Object.assign(mark.style, { left: r.x * 100 + '%', top: r.y * 100 + '%', width: r.w * 100 + '%', height: r.h * 100 + '%' });
}
function visibleText(node: Element) {
    let text = (node as HTMLElement).innerText;
    if (text == null) { // SVG has no innerText. Only its text elements paint copy on the picture.
        const labels = node.matches('text, tspan') ? [node] : node.querySelectorAll('text');
        text = [...labels].filter(visible).map(el => el.textContent).join(' ');
    }
    return Array.from(text.replace(/\s+/g, ' ').trim().slice(0, 160)).slice(0, 80).join('');
}
function visible(node: Element) {
    if (node.checkVisibility) return node.checkVisibility({ opacityProperty: true, visibilityProperty: true });
    const st = node.ownerDocument.defaultView!.getComputedStyle(node);
    return st.visibility === 'visible' && st.opacity !== '0';
}
function describe(node?: Element) {
    try {
        if (!node) return;
        const text = visibleText(node), tag = node.localName.toLowerCase(), names = [];
        const key = Object.keys(node).find(k => k.startsWith('__reactFiber$'));
        for (let f = key && Reflect.get(node, key); f && names.length < 3; f = f.return) {
            if (typeof f.type !== 'function') continue;
            const name = f.type.displayName || f.type.name;
            if (name && !/^[a-z]|^(Anonymous|StrictMode|Suspense|Fragment)$/.test(name)) names.push(name);
        }
        return { tag, ...(text && { text }), ...(names.length && { comp: names.join(' < ') }) };
    } catch {} // Optional metadata must never prevent saving the rectangle.
}

export function mountPicker({ box, frame, director }: { box: HTMLElement; frame: HTMLIFrameElement; director: () => Director | null }) {
    const doc = box.ownerDocument, win = doc.defaultView!;
    if (!doc.getElementById('vkp-style')) {
        const style = doc.createElement('style'); style.id = 'vkp-style'; style.textContent = css; doc.head.append(style);
    }
    function layer(parent: HTMLElement, cls: string) {
        const el = doc.createElement('div'); el.className = cls; parent.append(el); return el;
    }
    let saved: HTMLElement | null = null, cancel: (() => void) | null = null;
    function show(region: Region | null) {
        if (!region) { saved?.remove(); saved = null; return; }
        saved ??= layer(box, 'vkp-outline vkp-saved');
        paint(saved, region);
    }
    function hit(x: number, y: number) {
        try {
            const d = director(), w = d?.width || frame.clientWidth, h = d?.height || frame.clientHeight;
            let best;
            for (const node of frame.contentDocument!.elementsFromPoint(x * w, y * h)) {
                const b = node.getBoundingClientRect(), area = b.width * b.height;
                if (!area || area > .6 * w * h || node.matches('html, body')) continue;
                if (!visible(node)) continue;
                const preferred = node.matches('svg, canvas, img, video') || !!visibleText(node);
                if (best && ((best.preferred && !preferred) || (preferred === best.preferred && area >= best.area))) continue;
                const region = rect(b.left / w, b.top / h, b.right / w, b.bottom / h);
                if (region.w > 0 && region.h > 0) best = { node, region, preferred, area };
            }
            return best;
        } catch {} // A film may be navigating or inaccessible.
    }
    function start(done: (region: Region | null) => void) {
        cancel?.();
        const previous = doc.activeElement;
        const overlay = layer(box, 'vkp-overlay'), preview = layer(overlay, 'vkp-outline');
        preview.hidden = true;
        layer(overlay, 'vkp-hint').textContent = msg('pick.hint');
        overlay.tabIndex = -1; overlay.focus({ preventScroll: true }); // Esc also works after entering from the iframe.
        let origin: { x: number; y: number } | undefined, pointer: number | undefined, dragging = false;
        function finish(region: Region | null) {
            if (cancel !== stop) return;
            cancel = null;
            win.removeEventListener('keydown', key, true);
            win.removeEventListener('contextmenu', menu, true);
            overlay.remove();
            if (!region && previous?.isConnected) (previous as HTMLElement).focus({ preventScroll: true });
            done(region);
        }
        function stop() { finish(null); }
        function menu(e: MouseEvent) { e.preventDefault(); e.stopPropagation(); stop(); }
        function key(e: KeyboardEvent) {
            e.stopImmediatePropagation(); e.preventDefault();
            if (e.key === 'Escape') stop();
        }
        cancel = stop;
        win.addEventListener('keydown', key, true);
        win.addEventListener('contextmenu', menu, true);
        overlay.onpointercancel = overlay.onlostpointercapture = e => { if (e.pointerId === pointer) stop(); };
        function point(e: PointerEvent, b: DOMRect) {
            return { x: clamp((e.clientX - b.left) / b.width), y: clamp((e.clientY - b.top) / b.height) };
        }
        overlay.onpointerdown = e => {
            if (e.button !== 0 || pointer != null) return;
            e.preventDefault();
            pointer = e.pointerId; origin = point(e, overlay.getBoundingClientRect());
            overlay.setPointerCapture(pointer);
        };
        function selection(e: PointerEvent): { region: Region; node?: Element } | undefined {
            const b = overlay.getBoundingClientRect(), p = point(e, b);
            if (origin) {
                const dx = p.x - origin.x, dy = p.y - origin.y;
                dragging ||= Math.max(Math.abs(dx) * b.width, Math.abs(dy) * b.height) >= 8;
                if (dragging) {
                    // Even a horizontal/vertical stroke gets a selectable, in-frame width and height.
                    const w = Math.min(1, Math.max(Math.abs(dx), 8 / b.width)), h = Math.min(1, Math.max(Math.abs(dy), 8 / b.height));
                    const x = clamp(dx < 0 ? origin.x - w : origin.x, 1 - w), y = clamp(dy < 0 ? origin.y - h : origin.y, 1 - h);
                    return { region: rect(x, y, x + w, y + h) };
                }
            }
            return hit(p.x, p.y);
        }
        overlay.onpointermove = e => {
            if (pointer == null || e.pointerId === pointer) paint(preview, selection(e)?.region);
        };
        overlay.onpointerleave = () => { if (pointer == null) paint(preview, null); };
        overlay.onpointerup = e => {
            if (e.pointerId !== pointer || e.button !== 0) return;
            const pick = selection(e);
            let r = pick?.region;
            if (!r) {
                const p = point(e, overlay.getBoundingClientRect()), x = clamp(p.x - .06, .88), y = clamp(p.y - .06, .88);
                r = rect(x, y, x + .12, y + .12);
            }
            const el = describe(dragging ? hit(r.x + r.w / 2, r.y + r.h / 2)?.node : pick?.node);
            finish(el ? { ...r, el } : r);
        };
    }
    return { start, show };
}
