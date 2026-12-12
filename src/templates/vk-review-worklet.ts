// AudioWorkletGlobalScope is separate from the window in the review player.
declare const currentTime: number;
declare class AudioWorkletProcessor {
    readonly port: MessagePort;
}
declare function registerProcessor(name: string, processor: typeof VkRecorder): void;

class VkRecorder extends AudioWorkletProcessor {
    private recording = false;
    private first = false;
    private readonly buffer = new Float32Array(4096);
    private count = 0;

    constructor() {
        super();
        this.port.onmessage = ({ data }: MessageEvent<'start' | 'stop'>) => {
            if (data === 'start') {
                this.recording = true;
                this.first = true;
                this.count = 0;
            } else if (data === 'stop') {
                this.recording = false;
                this.flush();
                this.port.postMessage({ done: true });
            }
        };
    }

    private flush() {
        if (!this.count) return;
        const pcm = this.buffer.slice(0, this.count);
        this.port.postMessage({ pcm }, [pcm.buffer]);
        this.count = 0;
    }

    process(inputs: Float32Array[][]) {
        if (!this.recording) return true;
        if (this.first) {
            this.port.postMessage({ first: currentTime });
            this.first = false;
        }
        const channel = inputs[0]?.[0];
        const length = channel?.length ?? 128;
        for (let i = 0; i < length; i++) {
            this.buffer[this.count++] = channel?.[i] ?? 0;
            if (this.count === this.buffer.length) this.flush();
        }
        return true;
    }
}

registerProcessor('vk-recorder', VkRecorder);
export {};
