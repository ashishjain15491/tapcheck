/*
 * Approved screenshots. Once tapcheck-approved/<platform>/ exists next to tapcheck.yml (APPROVE=1 makes it), each
 * screen the audit and ux suites look at is also shot with visual.mask covered (live prices, clocks) and compared with
 * its approved shot: "looks as approved" passes, or warns with an image of the approved shot, this one and the pixels
 * that changed in red. Approved shots live in one folder per platform, as macOS and Linux draw fonts differently.
 *
 * Jev's answers about approved screens are kept in jev.json beside them: a screen whose shots match its approved ones
 * exactly gets those answers back instead of a new Jev call. APPROVE=1 saves this run's shots and Jev's answers.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Page } from 'playwright';
import type { Config } from './config.ts';

type Answer = { answer: unknown; at: string };
export const approving = () => process.env.APPROVE === '1';
export const folder = (cfg: Config) => `${cfg.root}/tapcheck-approved/${process.platform}`;
export const inUse = (cfg: Config) => approving() || existsSync(folder(cfg));

const ids = new Map<string, string>(); // a slice's file → its approved name, <side>/<key>-<n>
const same = new Set<string>(); // slices whose comparison shot matches the approved one exactly
let store: { dir: string; answers: Record<string, Answer> } | undefined;
const answers = (cfg: Config) => {
    if (store?.dir !== folder(cfg)) store = { dir: folder(cfg), answers: existsSync(`${folder(cfg)}/jev.json`) ? JSON.parse(readFileSync(`${folder(cfg)}/jev.json`, 'utf8')) : {} };
    return store.answers;
};

/** The share of pixels that differ between two PNGs (beyond anti-aliasing); with any, an image of a, b and the changes. */
async function diff(page: Page, a: Buffer, b: Buffer) {
    return page.evaluate(async ([a, b]) => {
        const load = async (src: string) => { const im = new Image(); im.src = src; await im.decode(); return im; };
        const [x, y] = await Promise.all([load(a), load(b)]);
        const w = Math.max(x.width, y.width), h = Math.max(x.height, y.height);
        const pixels = (im: HTMLImageElement) => { const c = new OffscreenCanvas(w, h), g = c.getContext('2d')!; g.drawImage(im, 0, 0); return g.getImageData(0, 0, w, h).data; };
        const pa = pixels(x), pb = pixels(y);
        const c = document.createElement('canvas'); c.width = w * 3; c.height = h;
        const g = c.getContext('2d')!, out = g.createImageData(w, h);
        let n = 0;
        for (let i = 0; i < pa.length; i += 4) {
            const off = Math.abs(pa[i] - pb[i]) + Math.abs(pa[i + 1] - pb[i + 1]) + Math.abs(pa[i + 2] - pb[i + 2]) + Math.abs(pa[i + 3] - pb[i + 3]) > 48;
            if (off) n++;
            const grey = 170 + (pb[i] + pb[i + 1] + pb[i + 2]) / 9; // the page now, faded, under the changes
            out.data.set(off ? [220, 38, 38, 255] : [grey, grey, grey, 255], i);
        }
        if (!n) return { share: 0, sizes: '', png: '' };
        g.fillStyle = '#fff'; g.fillRect(0, 0, w * 3, h);
        g.drawImage(x, 0, 0); g.drawImage(y, w, 0); g.putImageData(out, w * 2, 0);
        return { share: n / (w * h), sizes: x.width !== y.width || x.height !== y.height ? `${x.width}×${x.height} then, ${y.width}×${y.height} now` : '', png: c.toDataURL('image/png').split(',')[1] };
    }, [`data:image/png;base64,${a.toString('base64')}`, `data:image/png;base64,${b.toString('base64')}`]);
}

type Rec = (f: { status: 'pass' | 'warn' | 'info'; detail: string; evidence?: string[] }) => void;
/**
 * Compares a screen's slices with the approved ones and says so in one finding, or saves them with APPROVE=1.
 * `shoot(i)` takes slice i again, at its scroll position, with visual.mask covered.
 */
export async function compare(cfg: Config, page: Page, rec: Rec, side: string, key: string, files: string[], shoot: (i: number) => Promise<Buffer>) {
    const changed: string[] = [], evidence: string[] = [];
    let missing = 0, within = false;
    const scratch = await page.context().newPage();
    try {
        for (const [i, file] of files.entries()) {
            const id = `${side}/${key}-${i + 1}`, at = `${folder(cfg)}/${id}.png`, now = await shoot(i);
            ids.set(file, id); same.delete(file);
            if (approving()) { mkdirSync(dirname(at), { recursive: true }); writeFileSync(at, now); continue; }
            if (!existsSync(at)) { missing++; continue; }
            const d = await diff(scratch, readFileSync(at), now);
            if (!d.share) { same.add(file); continue; }
            if (d.share <= cfg.visual.threshold && !d.sizes) { within = true; continue; }
            const out = file.replace(/\.png$/, '-changed.png');
            writeFileSync(out, Buffer.from(d.png, 'base64'));
            changed.push(`${files.length > 1 ? `slice ${i + 1}: ` : ''}${(d.share * 100).toFixed(1)}% of pixels${d.sizes ? ` (${d.sizes})` : ''}`);
            evidence.push(out);
        }
    } finally { await scratch.close(); }
    if (approving()) rec({ status: 'info', detail: `approved: ${files.length} screenshot(s) saved to ${folder(cfg)}/${side}` });
    else if (changed.length) rec({ status: 'warn', detail: `changed since approved: ${changed.join('; ')}. In the image: approved, now, and what changed in red. APPROVE=1 approves the new look`, evidence });
    else if (missing) rec({ status: 'info', detail: `no approved screenshot yet for ${missing} of ${files.length}: APPROVE=1 saves this run's` });
    else rec({ status: 'pass', detail: `matches the approved screenshots${within ? ' (within visual.threshold)' : ''}` });
}

const keyOf = (label: string, questions: unknown, images: string[], model?: string) =>
    createHash('sha256').update(JSON.stringify([model ?? '', label, questions, images.map((f) => ids.get(f))])).digest('hex');
/** Jev's approved answer to this question about these slices, when every slice matches its approved shot. */
export function recall(cfg: Config | undefined, label: string, questions: unknown, images: string[], model?: string): Answer | undefined {
    if (!cfg || approving() || !images.length || !images.every((f) => same.has(f))) return undefined;
    return answers(cfg)[keyOf(label, questions, images, model)];
}
/** With APPROVE=1, keeps Jev's answer about approved slices, for later runs whose screens match. */
export function remember(cfg: Config | undefined, label: string, questions: unknown, images: string[], answer: unknown, model?: string) {
    if (!cfg || !approving() || !images.length || !images.every((f) => ids.has(f))) return;
    answers(cfg)[keyOf(label, questions, images, model)] = { answer, at: new Date().toISOString().slice(0, 10) };
}
/** With APPROVE=1, writes the answers kept in this run beside the approved shots. */
export function save(cfg: Config) {
    if (!approving() || !store) return;
    mkdirSync(folder(cfg), { recursive: true });
    writeFileSync(`${folder(cfg)}/jev.json`, JSON.stringify(store.answers, null, 1));
}
