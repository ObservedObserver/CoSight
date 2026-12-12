// Values produced by parseArgs. Configuration overrides also come from URLSearchParams.
export interface CliArgs {
    _: string[];
    [flag: string]: string | string[] | boolean | undefined;
}
export interface ReviewProfile {
    audio: string;
    voice: string;
    query?: Record<string, string>;
    meta?: string;
    music?: string;
    report?: string;
    speakers?: Record<string, string>;
    mixEditor?: { speed?: number; voice: string; music: string; adapter?: string };
}
export interface ProjectConfig {
    dir: string;
    srcDir?: string;
    liveUrl?: string;
    rewrite?: (text: string) => string;
    configFile: string | null;
    defaultsFile: string | null;
    ownWatch: boolean;
    url: string;
    query: Record<string, string>;
    size: number[] | null;
    fps: number | null;
    speed?: number;
    preroll: number;
    workers: number | 'auto';
    out: string;
    name: string;
    watch: string[];
    deps: boolean;
    otherRenders?: string;
    layout: {
        film: string; chapters: string; voice: string; lang: string;
        scenes: string[]; subs: string; music: string;
    };
    review?: { profiles?: ReviewProfile[]; musicPrefer?: string; prompter?: string };
    prompter?: string;
    checkpoints?: boolean;
    thumbs?: boolean;
    diff?: boolean;
}

export interface EncoderProfile {
    name: string;
    fps: number | null;
    scale: number;
    codec: string;
    preset?: string;
    crf?: number;
    q?: number;
    jpeg: number;
    dsf: number;
}
export type Clock = Awaited<ReturnType<typeof import('../scripts/lib/core.mjs').probeClock>>;
export type LocatedPackage = NonNullable<ReturnType<typeof import('../scripts/lib/env.mjs').locate>>;
export type MixProfile = ReturnType<typeof import('../scripts/lib/mix-editor.mjs').mixProfiles>[number];
export interface Gains { voiceDb: number; musicDb: number; revision: number }
