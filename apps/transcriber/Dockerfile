# Escronet transcription worker (faster-whisper + Postgres queue).
# GPU: run with `--runtime=nvidia --gpus all` (the host needs only the NVIDIA driver;
# CUDA/cuDNN user-space libraries come from the pip wheels). CPU: WHISPER_DEVICE=cpu.
FROM python:3.12-slim

ENV PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    HF_HOME=/models \
    HF_HUB_DISABLE_TELEMETRY=1

WORKDIR /app
COPY requirements.txt .
RUN pip install -r requirements.txt

ENV LD_LIBRARY_PATH=/usr/local/lib/python3.12/site-packages/nvidia/cublas/lib:/usr/local/lib/python3.12/site-packages/nvidia/cudnn/lib

COPY transcriber ./transcriber

# Models are downloaded on first start into /models (mount a volume to keep them).
RUN useradd --system --uid 10001 --home /app app && mkdir -p /models && chown app /models
USER app

CMD ["python", "-m", "transcriber"]
