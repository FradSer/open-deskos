# syntax=docker/dockerfile:1
FROM ghcr.io/astral-sh/uv:0.14.0@sha256:63f073253f2826c7776cfd6072c08003422c4ada0ed87c7edc734ad2358f2c7f AS uv
FROM python:3.12.16-slim-bookworm@sha256:632b142d1919e68b62ff253ce73cec78dc0ea7ae7809f096f50e36311ac3d0b2
COPY --from=uv /uv /usr/local/bin/uv
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 UV_PYTHON_DOWNLOADS=never
WORKDIR /app
COPY pyproject.toml uv.lock .python-version ./
RUN uv sync --locked --no-dev --no-install-project
COPY poller.py plugin_host.py plugin_config.py plugin_control.py management_channel.py development_plugins.py healthcheck.py ./
RUN chmod 0444 ./*.py pyproject.toml uv.lock .python-version \
    && groupadd --gid 1000 odk \
    && useradd --uid 1000 --gid 1000 --create-home odk
ENV PATH="/app/.venv/bin:$PATH" ODK_FUTU_CONTROL=/run/odk-futu/control.sock
USER 1000:1000
RUN python -c "import healthcheck" && python poller.py --plugins validate >/dev/null
STOPSIGNAL SIGTERM
HEALTHCHECK --interval=30s --timeout=10s --start-period=60s CMD ["python", "/app/healthcheck.py"]
ENTRYPOINT ["python", "/app/poller.py"]
