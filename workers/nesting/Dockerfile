# Build context is ./workers (repo CI sets it) so the shared worker_common
# package can be installed into the image.
# Match nesting/engine/rust-toolchain.toml. Geometry has its own toolchain.
FROM rust:1.94.1 AS builder

WORKDIR /app

# Only the engine workspace is needed to build the binary.
COPY nesting/engine ./engine

WORKDIR /app/engine
RUN cargo build --release --locked -p nest-engine

FROM rust:1.88 AS geometry
WORKDIR /src/geometry
COPY geometry/Cargo.toml geometry/Cargo.lock ./
COPY geometry/crates ./crates
RUN cargo build --locked --release -p nest-import --bin nest-import-cli --no-default-features

# Stage 2: Create the final runtime image
FROM python:3.11-slim

# Create a non-root user
RUN groupadd -r appuser && useradd -r -g appuser appuser

WORKDIR /app

# Upgrade pip to latest version
RUN pip install --upgrade pip

# Shared worker plumbing (mongo connection, crypto, logging, worker loop).
COPY common /opt/common
RUN pip install --no-cache-dir /opt/common

# Copy requirements and install Python dependencies
COPY nesting/requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# Copy the built nest-engine binary from the builder stage
COPY --from=builder /app/engine/target/release/nest-engine /usr/local/bin/nest-engine
COPY --from=geometry /src/geometry/target/release/nest-import-cli /usr/local/bin/nest-import-cli
RUN chmod +x /usr/local/bin/nest-engine

# Copy the Python application code
COPY nesting/ .

# Change ownership of the app directory to the non-root user
RUN chown -R appuser:appuser /app

# Switch to non-root user
USER appuser

# Verify nest-engine is available
RUN nest-engine --help || echo "nest-engine help check failed"

CMD ["python", "main.py"]
