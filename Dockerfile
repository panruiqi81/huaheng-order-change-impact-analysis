FROM python:3.12-slim

ARG PIP_INDEX_URL=https://pypi.org/simple

WORKDIR /app

ENV PYTHONDONTWRITEBYTECODE=1
ENV PYTHONUNBUFFERED=1

RUN groupadd --system appuser && useradd --system --gid appuser --create-home appuser

COPY mvp/requirements.txt /app/mvp/requirements.txt
RUN pip install --no-cache-dir -i "${PIP_INDEX_URL}" -r /app/mvp/requirements.txt

COPY --chown=appuser:appuser prototype /app/prototype
COPY --chown=appuser:appuser mvp /app/mvp
RUN mkdir -p /app/mvp/out/logs /app/mvp/out/confirmations && chown -R appuser:appuser /app/mvp/out

USER appuser
WORKDIR /app/mvp
EXPOSE 7860

CMD ["python", "-m", "uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "7860"]
