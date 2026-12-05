import { execa } from 'execa';
export const defaultFfmpegPath = 'ffmpeg';
export async function doesFfmpegSupportCodec(codec, ffmpegPath = defaultFfmpegPath) {
    try {
        const { stdout } = await execa(ffmpegPath, ['-codecs']);
        return stdout.includes(codec);
    }
    catch (error) {
        throw new Error(`FFmpeg not found at path: ${ffmpegPath}, error: ${error}`);
    }
}
export async function isFfmpegInstalled(ffmpegPath = defaultFfmpegPath) {
    try {
        await execa(ffmpegPath, ['-codecs']);
        return true;
    }
    catch (_) {
        return false;
    }
}
//# sourceMappingURL=ffmpeg.js.map
