/** Canvas artwork shared by the desktop editor and the footage page. */
import type { PlacedClip } from '../types/cut.js';

export const CUT_ART = ['Still', 'Motion', 'NativeTitle', 'NativeCaption'] as const;

/** The CLI and desktop use the same type and spacing for plain text clips. */
export const TEXT_FONT = `'Inter Tight',Inter,'Helvetica Neue','PingFang SC','Hiragino Sans GB','Noto Sans SC','Noto Sans CJK SC','Microsoft YaHei',sans-serif`;

/** Number of frames on each edge. FFmpeg applies the fade to the prepared picture. */
export function textFade(c: PlacedClip) {
    return c.text === undefined || c.kind === 'main' ? 0 : Math.min(6, Math.floor((c.end - c.start) / 3));
}

export function textLayout(c: PlacedClip, width: number, height: number, captions = false) {
    const props = c.props ?? {}, u = Math.min(width, height) / 1080;
    const size = Number(props.size ?? 64) * u, place = String(props.pos ?? (c.kind === 'main' ? 'center' : 'lower'));
    const color = String(props.color ?? '#fff');
    return {
        place, top: 84 * u, side: 96 * u, bottom: (captions && place === 'lower' ? 168 : 84) * u, percent: 86,
        color: /[;{}"<>\\]|url\s*\(/i.test(color) ? '#fff' : color,
        shadows: [{ y: 2 * u, blur: 14 * u, color: 'rgba(0,0,0,.55)' }, { y: 0, blur: 3 * u, color: 'rgba(0,0,0,.5)' }],
        title: { text: c.text ?? '', weight: 600, size, leading: 1.2, spacing: '-.01em' },
        sub: { text: props.sub ? String(props.sub) : '', weight: 400, size: 0.55 * size, leading: 1.4, gap: 10 * u, opacity: 0.86 },
    };
}

const escape = (s: unknown) => String(s ?? '').replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!);
export function textHtml(c: PlacedClip, W: number, H: number, captions: boolean) {
    const { place, top, side, bottom, percent, color, shadows, title, sub } = textLayout(c, W, H, captions);
    const box = place === 'center' ? 'align-items:center;justify-content:center;text-align:center' : place === 'top' ? 'align-items:flex-start;justify-content:flex-start' : 'align-items:flex-end;justify-content:flex-start';
    const shadow = shadows.map(s => `0 ${s.y ? s.y + 'px' : '0'} ${s.blur}px ${s.color}`).join(',');
    return `<div style="position:absolute;inset:0;display:flex;${box};padding:${top}px ${side}px ${bottom}px"><div style="max-width:${percent}%;color:${escape(color)};text-shadow:${shadow}">
<div style="font:${title.weight} ${title.size}px/${title.leading} ${TEXT_FONT};letter-spacing:${title.spacing};white-space:pre-wrap">${escape(title.text)}</div>${sub.text ? `<div style="font:${sub.weight} ${sub.size}px/${sub.leading} ${TEXT_FONT};margin-top:${sub.gap}px;opacity:${sub.opacity};white-space:pre-wrap">${escape(sub.text)}</div>` : ''}</div></div>`;
}
export function captionHtml(text: string, size: number, W: number, H: number, top: boolean) {
    const u = Math.min(W, H) / 1080;
    return `<div style="position:absolute;left:0;right:0;${top ? 'top' : 'bottom'}:${58 * u}px;text-align:center"><span style="display:inline-block;max-width:84%;font:500 ${size * u}px/1.35 ${TEXT_FONT};color:#fff;background:rgba(8,9,10,.72);border-radius:${8 * u}px;padding:${6 * u}px ${18 * u}px;white-space:pre-wrap">${escape(text)}</span></div>`;
}

export function paintStill(ctx: CanvasRenderingContext2D, image: HTMLImageElement) {
    const { width, height } = ctx.canvas, w = image.naturalWidth, h = image.naturalHeight;
    const scale = Math.max(width / w, height / h);
    ctx.drawImage(image, (width - w * scale) / 2, (height - h * scale) / 2, w * scale, h * scale);
}

export function paintMotion(ctx: CanvasRenderingContext2D, design: string, time: number) {
    ctx.save();
    ctx.scale(ctx.canvas.width / 1280, ctx.canvas.height / 720);
    const tau = Math.PI * 2;
    const disc = (x: number, y: number, r: number, fill: string | CanvasGradient) => {
        ctx.beginPath();
        ctx.arc(x, y, r, 0, tau);
        ctx.fillStyle = fill;
        ctx.fill();
    }
    if (design === 'dawn') {
        const sky = ctx.createLinearGradient(0, 0, 0, 720);
        sky.addColorStop(0, '#151732');
        sky.addColorStop(0.6, '#b24446');
        sky.addColorStop(1, '#ffb252');
        ctx.fillStyle = sky;
        ctx.fillRect(0, 0, 1280, 720);
        const y = 460 - 110 * Math.sin(time * 0.39);
        disc(880, y, 178, '#ffe198');
        for (let j = 0; j < 6; j++) {
            ctx.beginPath();
            ctx.moveTo(0, 720);
            for (let x = 0; x <= 1280; x += 4) {
                const phase = (x + time * (12 + j * 8)) * 0.006 + j * 6.8;
                ctx.lineTo(x, 432 + j * 46 + 45 * Math.sin(phase) + 28 * Math.cos(phase * 1.85));
            }
            ctx.lineTo(1280, 720);
            ctx.fillStyle = ['#ba5347', '#943f46', '#6e3645', '#452a40', '#302139', '#181930'][j];
            ctx.fill();
        }
    } else if (design === 'pulse') {
        ctx.fillStyle = '#06191f';
        ctx.fillRect(0, 0, 1280, 720);
        for (let line = 0; line < 64; line++) {
            ctx.beginPath();
            for (let x = 0; x <= 1280; x += 5) {
                const amp = 148 + 85 * Math.sin(time * 0.7);
                const y = 360 + amp * Math.sin(x * 0.005 + time * 0.83 + line * 0.034) + 4 * (line - 32);
                ctx.lineTo(x, y + 55 * Math.cos(x * 0.009 - time + line * 0.03));
            }
            ctx.strokeStyle = `hsla(${163 + line},90%,68%,.47)`;
            ctx.stroke();
        }
    } else {
        ctx.fillStyle = '#121021';
        ctx.fillRect(0, 0, 1280, 720);
        ctx.translate(640, 360);
        ctx.rotate(-0.44 + 0.15 * Math.sin(time * 0.48));
        for (let n = 1; n <= 12; n++) {
            const r = 190 + n * 45;
            ctx.beginPath();
            ctx.ellipse(0, 0, r, r * 0.52, 0, 0, tau);
            ctx.strokeStyle = '#a39ef854';
            ctx.stroke();
            const angle = time * (0.8 - n * 0.04) + n * 2.4;
            disc(r * Math.cos(angle), r * 0.52 * Math.sin(angle), n % 3 === 0 ? 8 : 4, '#c0baff');
        }
        const g = ctx.createRadialGradient(-100, -110, 3, 0, 0, 214);
        g.addColorStop(0, '#e8c3ff');
        g.addColorStop(0.4, '#7758ff');
        g.addColorStop(1, '#16112b');
        disc(0, 0, 214, g);
    }
    ctx.restore();
}

export function paintTitle(ctx: CanvasRenderingContext2D, title: string, subtitle: string, local: number, duration: number, motion: boolean, offset: number) {
    if (!title && !subtitle) return;
    ctx.save();
    ctx.scale(ctx.canvas.width / 1280, ctx.canvas.height / 720);
    ctx.globalAlpha = Math.min(1, 0.55 + local * 2, 0.55 + (duration - local) * 2);
    ctx.fillStyle = '#0808112e';
    ctx.fillRect(0, 0, 1280, 720);
    ctx.fillStyle = 'white';
    ctx.textAlign = 'center';
    ctx.shadowColor = '#0008';
    ctx.shadowBlur = 14;
    if (motion) ctx.translate(0, 50 * Math.exp(-6 * (offset + local)));
    ctx.font = motion ? 'bold 112px system-ui' : 'italic 132px "Times New Roman", serif';
    ctx.letterSpacing = '-4px';
    ctx.fillText(title, 640, subtitle ? 340 : 395, 1120);
    ctx.font = '500 20px system-ui';
    ctx.letterSpacing = '7px';
    ctx.fillText(subtitle, 640, 402, 1100);
    ctx.restore();
}

// Use the same 1280 × 720 design coordinates in the viewer and the export.
const inset = 52;
const words = new Intl.Segmenter(undefined, { granularity: 'word' });
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

export function textLines(ctx: CanvasRenderingContext2D, text: string, width: number) {
    const lines: string[] = [];
    for (const paragraph of text.split(/\r\n?|\n/)) {
        let line = '';
        function append(part: string) {
            if (line && ctx.measureText(line + part).width > width) {
                lines.push(line.trimEnd());
                line = '';
            }
            line += line ? part : part.trimStart();
        }
        for (const { segment } of words.segment(paragraph)) {
            // Break long URLs without separating a combining mark or a joined emoji.
            if (ctx.measureText(segment).width > width) {
                for (const glyph of graphemes.segment(segment)) append(glyph.segment);
            } else append(segment);
        }
        lines.push(line.trimEnd());
    }
    return lines;
}

function layout(ctx: CanvasRenderingContext2D, text: string, size: number) {
    const font = (px: number) => '600 ' + px + 'px system-ui, sans-serif';
    let px = size;
    ctx.font = font(px);
    let lines = textLines(ctx, text, 1080);
    // A verbose cue can reclaim horizontal room at a smaller size. Preserve every
    // explicit line break, even when the user imported a whole paragraph.
    if (lines.length > 4 && px > 22) {
        px = Math.max(22, Math.floor(px * Math.sqrt(4 / lines.length)));
        ctx.font = font(px);
        lines = textLines(ctx, text, 1080);
    }
    const widest = lines.reduce((n, line) => Math.max(n, ctx.measureText(line).width), 0);
    const leading = px * 1.32;
    return { text, size, font: ctx.font, lines, leading, w: widest + 36, h: leading * lines.length + 18 };
}

// Cache only the current cue. Measuring every word at playback speed is expensive.
const last = new WeakMap<CanvasRenderingContext2D, ReturnType<typeof layout>>();

export function paintCaption(ctx: CanvasRenderingContext2D, text: string, size: number, top: boolean) {
    ctx.save();
    ctx.scale(ctx.canvas.width / 1280, ctx.canvas.height / 720);
    let box = last.get(ctx);
    if (!box || box.text !== text || box.size !== size) {
        box = layout(ctx, text, size);
        last.set(ctx, box);
    }
    const { font, lines, leading, w, h } = box;
    const scale = Math.min(1, (720 - 2 * inset) / h, (1280 - 2 * inset) / w);
    ctx.translate(640, top ? inset : 720 - inset - h * scale);
    ctx.scale(scale, scale);
    ctx.fillStyle = 'rgba(7, 9, 14, 0.79)';
    ctx.beginPath();
    ctx.roundRect(-w / 2, 0, w, h, 12);
    ctx.fill();
    ctx.font = font;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = 'white';
    for (const [i, line] of lines.entries()) ctx.fillText(line, 0, 9 + (i + 0.5) * leading);
    ctx.restore();
}
