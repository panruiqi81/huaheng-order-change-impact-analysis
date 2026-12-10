FROM python:3.11-slim

WORKDIR /app

ENV PYTHONDONTWRITEBYTECODE=1
ENV PYTHONUNBUFFERED=1

COPY mvp/requirements.txt /app/mvp/requirements.txt
RUN pip install --no-cache-dir -r /app/mvp/requirements.txt -i https://mirrors.aliyun.com/pypi/simple/

COPY prototype /app/prototype
COPY mvp /app/mvp

WORKDIR /app/mvp
EXPOSE 7860

CMD ["python", "-m", "uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "7860"]
