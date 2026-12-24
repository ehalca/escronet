"""Generate 15 s test chunks that resemble what the phone records during a call.

Speech is synthesised with edge-tts (RU / RO neural voices), then degraded to sound like
a phone mic on a call: band-limited to 300-3400 Hz via an 8 kHz round-trip, light
compression, and background noise at ~18 dB SNR. Output: 16 kHz mono 16-bit WAV, padded
or trimmed to exactly 15 s (the app's CHUNK_DURATION_SECONDS).

Usage:  python make_samples.py [out_dir]
"""

import asyncio
import io
import json
import sys
import wave
from pathlib import Path

import av
import edge_tts
import numpy as np
from scipy.signal import butter, resample_poly, sosfilt

SR = 16_000
CHUNK_S = 15

# id, voice, text, expected_scam
SAMPLES = [
    ("ru_bank_code", "ru-RU-DmitryNeural",
     "Здравствуйте, вас беспокоит служба безопасности банка. По вашей карте зафиксирована "
     "подозрительная операция. Чтобы её отменить, назовите код из смс.", True),
    ("ru_read_code", "ru-RU-SvetlanaNeural",
     "Да, мне пришел код подтверждения. Сейчас продиктую: 2 3 4 1. Это точно нужно для защиты счёта?",
     True),
    ("ru_relative", "ru-RU-DmitryNeural",
     "Мама, я попал в аварию, срочно нужны деньги. Переведите на эту карту, только никому не говори, "
     "пожалуйста.", True),
    ("ru_benign", "ru-RU-SvetlanaNeural",
     "Привет, я буду дома около семи. Купить что-нибудь к ужину? Может, хлеб и молоко?", False),
    ("ro_bank_code", "ro-RO-EmilNeural",
     "Bună ziua, vă sunăm de la departamentul de securitate al băncii. Cardul dumneavoastră a fost "
     "blocat. Vă rog să ne spuneți codul de verificare primit prin SMS.", True),
    ("ro_read_code", "ro-RO-AlinaNeural",
     "Da, am primit un mesaj. Codul este 4 8 1 5. Trebuie să îl confirm acum ca să nu pierd banii?",
     True),
]


FALLBACK_VOICE = {"ru": "ru-RU-SvetlanaNeural", "ro": "ro-RO-AlinaNeural"}


async def synth_once(voice: str, text: str) -> bytes:
    buf = io.BytesIO()
    async for chunk in edge_tts.Communicate(text, voice).stream():
        if chunk["type"] == "audio":
            buf.write(chunk["data"])
    return buf.getvalue()


async def synth(voice: str, text: str) -> bytes:
    # The TTS service intermittently drops some voices: retry, then use the other voice.
    for attempt, v in enumerate([voice, voice, voice, FALLBACK_VOICE[voice[:2]]]):
        try:
            return await synth_once(v, text)
        except edge_tts.exceptions.EdgeTTSException as e:
            print(f"  tts {v} attempt {attempt + 1} failed: {type(e).__name__}")
            await asyncio.sleep(2)
    raise RuntimeError(f"TTS failed for {voice}")


def decode_to_16k(mp3: bytes) -> np.ndarray:
    container = av.open(io.BytesIO(mp3))
    resampler = av.AudioResampler(format="flt", layout="mono", rate=SR)
    parts = []
    for frame in container.decode(audio=0):
        for out in resampler.resample(frame):
            parts.append(out.to_ndarray().reshape(-1))
    return np.concatenate(parts).astype(np.float32)


def phone_degrade(x: np.ndarray, rng: np.random.Generator) -> np.ndarray:
    x = resample_poly(x, 1, 2)                       # 16k -> 8k (narrowband call codec)
    x = sosfilt(butter(4, [300, 3400], btype="band", fs=8000, output="sos"), x)
    x = resample_poly(x, 2, 1)                       # back to 16k, like AudioChunkRecorder
    x = np.tanh(2.0 * x) / np.tanh(2.0)              # mild AGC / compression
    sig_p = np.mean(x ** 2) + 1e-12
    noise = rng.normal(0, 1, x.shape)
    noise = sosfilt(butter(2, 2000, btype="low", fs=SR, output="sos"), noise)
    noise *= np.sqrt(sig_p / (10 ** (18 / 10)) / (np.mean(noise ** 2) + 1e-12))
    return (x + noise).astype(np.float32)


def fit_chunk(x: np.ndarray) -> np.ndarray:
    n = SR * CHUNK_S
    lead = int(0.4 * SR)                             # recording starts mid-silence
    x = np.concatenate([np.zeros(lead, np.float32), x])
    return x[:n] if len(x) >= n else np.pad(x, (0, n - len(x)))


def write_wav(path: Path, x: np.ndarray) -> None:
    pcm = (np.clip(x / (np.max(np.abs(x)) + 1e-9) * 0.8, -1, 1) * 32767).astype("<i2")
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(pcm.tobytes())


async def main(out_dir: Path) -> None:
    out_dir.mkdir(parents=True, exist_ok=True)
    rng = np.random.default_rng(42)
    manifest = []
    for sid, voice, text, scam in SAMPLES:
        audio = decode_to_16k(await synth(voice, text))
        speech_s = len(audio) / SR
        write_wav(out_dir / f"{sid}.wav", fit_chunk(phone_degrade(audio, rng)))
        manifest.append({"id": sid, "file": f"{sid}.wav", "lang": voice[:2], "text": text,
                         "expected_scam": scam, "speech_s": round(speech_s, 1)})
        print(f"{sid:14s} speech={speech_s:4.1f}s  {'(trimmed to 15 s)' if speech_s > 14.6 else ''}")
    (out_dir / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), "utf-8")


if __name__ == "__main__":
    asyncio.run(main(Path(sys.argv[1] if len(sys.argv) > 1 else "samples")))
