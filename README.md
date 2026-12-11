# Sami LLM Proxy Server

An HTTP forward proxy with CONNECT support for Companion and other clients. For remote clients, use a TLS listener in front of the proxy.

## Features

- ✅ **HTTP/HTTPS Proxy** - Standard HTTP proxy protocol with CONNECT method support
- ✅ **Basic Authentication** - Optional username/password protection
- ✅ **Brute Force Protection** - Automatic IP blocking after failed authentication attempts
- ✅ **IP Filtering** - Restrict access by IP addresses
- ✅ **Health Check Endpoint** - `/health` and `/status` endpoints for monitoring
- ✅ **Domain Logging** - INFO-level logging of target domains for monitoring and statistics
- ✅ **Configurable Logging** - Control log verbosity (error, info, debug)
- ✅ **Docker Ready** - Pre-configured for easy deployment
- ✅ **Lightweight** - Minimal dependencies, fast startup

## Set up an HTTPS proxy for Companion

This example uses Docker for the proxy and [stunnel](https://www.stunnel.org/) for TLS. Use a Linux server with Docker, stunnel and OpenSSL installed. Point a DNS name such as `proxy.example.com` at the server and obtain a TLS certificate for that name from a CA trusted by the computer running Companion. The example uses TCP port `8443` for clients.

### 1. Start the proxy with a password

Run these commands once in a new directory on the server. Keep `proxy.env` so you can reuse the same credentials when recreating the container.

```bash
(
  umask 077
  password=$(openssl rand -hex 24) && printf '%s\n' \
    'PROXY_AUTH_USERNAME=companion' \
    "PROXY_AUTH_PASSWORD=$password" > proxy.env
)
docker run -d --name sami-llm-proxy --restart unless-stopped \
  --env-file ./proxy.env \
  -p 127.0.0.1:8080:8080 \
  samiapp/sami-llm-proxy:latest
curl --fail --retry 5 --retry-all-errors http://127.0.0.1:8080/health
```

The proxy's HTTP listener stays on loopback. Allow inbound TCP `8443` in the server firewall and keep port `8080` private.

### 2. Enable TLS

Save this as `/etc/stunnel/companion-proxy.conf` and replace the example certificate and key paths. Use the full certificate chain and its matching private key.

```ini
foreground = yes
pid =

[companion-proxy]
client = no
accept = 0.0.0.0:8443
connect = 127.0.0.1:8080
cert = /etc/letsencrypt/live/proxy.example.com/fullchain.pem
key = /etc/letsencrypt/live/proxy.example.com/privkey.pem
```

Run `sudo stunnel /etc/stunnel/companion-proxy.conf` for the first check. On distributions that name the binary `stunnel4`, use that command instead. For ongoing use, run this configuration under your service manager and reload or restart stunnel after certificate renewal. stunnel forwards the connection as a TCP stream, preserving the HTTP `CONNECT` request.

### 3. Check and connect Companion

From the computer running Companion, run this command with your server's DNS name. Enter the password from `proxy.env` when curl prompts. A successful response from `https://example.com/` checks both the TLS connection to the proxy and the authenticated tunnel through it.

```bash
curl --fail --proxy https://proxy.example.com:8443 \
  --proxy-user companion https://example.com/
```

The proxy address is **`https://proxy.example.com:8443`**. Enter it in Companion's proxy settings using the separate fields below.

| Companion field | Value |
|---|---|
| Server | `proxy.example.com` |
| Port | `8443` |
| Type | `HTTPS` |
| Username | `companion` |
| Password | The value of `PROXY_AUTH_PASSWORD` in `proxy.env` |

## Configuration

### Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `PROXY_PORT` | `8080` | Port to listen on |
| `PROXY_ADDRESS` | `0.0.0.0` | Address to bind to (`0.0.0.0` = all interfaces) |
| `PROXY_AUTH_USERNAME` | - | Basic Auth username (optional) |
| `PROXY_AUTH_PASSWORD` | - | Primary Basic Auth password (required when a username is configured) |
| `PROXY_AUTH_SECONDARY_PASSWORD` | - | Optional secondary Basic Auth password for the same username |
| `LOG_LEVEL` | `info` | Logging level: `error`, `info`, or `debug` |
| `ALLOWED_IPS` | - | Comma-separated list of allowed IP addresses |
| `PROXY_DESTINATION_MODE` | `public` | `public` permits only public addresses for HTTP and CONNECT. `any` permits all destinations reachable from the proxy, including private addresses. |
| `PROXY_TIMEOUT_MS` | `1200000` | Request timeout in milliseconds (default: 20 minutes). Increase for slow LLM models with thinking mode |
| `AUTH_FAIL_RATE_LIMIT_WINDOW_MS` | `300000` | Time window in milliseconds for counting failed authentication attempts (default: 5 minutes) |
| `AUTH_FAIL_RATE_LIMIT_MAX_ATTEMPTS` | `10` | Maximum failed authentication attempts before IP is temporarily blocked (default: 10 attempts per window). Authenticated requests are not rate limited |
| `MAX_CONCURRENT_CONNECTIONS` | `50000` | Maximum number of concurrent connections (DoS protection). Large limit to allow high load |
| `MAX_URL_LENGTH` | `16384` | Maximum URL length in characters (DoS protection). Large limit (16KB) to allow long URLs but prevent memory exhaustion |

The proxy defaults to `public` when `PROXY_DESTINATION_MODE` is unset. When upgrading an existing deployment that relies on private destinations, set `PROXY_DESTINATION_MODE=any` explicitly. In Docker, `localhost` refers to the proxy container itself. The mode is read at startup. To change it, restart a local process with the new environment or recreate the Docker container. An invalid value prevents startup.

## Logs

```bash
# View logs
docker logs sami-llm-proxy

# Follow logs
docker logs -f sami-llm-proxy

# Last 100 lines
docker logs --tail 100 sami-llm-proxy
```

## Deployment notes

- Set the username and primary password together. During rotation, set the new value as the primary password and the previous value as the secondary password. Restart with both values before distributing the new credentials. When clients have switched, remove the secondary password and restart. Keep the password file outside version control.
- Limit access to the TLS port in the server firewall if you know the client IP addresses. To apply IP filtering and failed-login limits per client behind stunnel, use the optional mode below.
- Check for new image releases and renew the TLS certificate.

## Building from Source

```bash
# Clone repository
git clone https://github.com/sami-projects/sami-llm-proxy.git
cd sami-llm-proxy

# Build Docker image
docker build -t sami-llm-proxy .

# Or run directly with Node.js
npm install
npm run build
npm start
```

## Requirements

- Docker (for containerized deployment)
- Node.js 20+ (for direct deployment)
- A public TLS port (8443 in the example above) for remote clients

## Client IPs behind stunnel

To apply IP filtering and failed-login limits per client, keep the proxy's backend port private and reachable only by stunnel.

1. In `proxy.env`, set `PROXY_PROTOCOL_TRUSTED_PEERS` to stunnel's IP as seen by the proxy. This may be the Docker bridge gateway. Separate multiple trusted IPs with commas.
2. In the corresponding stunnel service, add `protocol = proxy` to send the client IP using PROXY protocol v1.

Check `/health` and an authenticated CONNECT through the stunnel HTTPS port before switching clients.

## License

This project is licensed under the MIT License - see the [LICENSE](LICENSE) file for details.

## Support

- 📖 [Full Documentation](https://github.com/sami-projects/sami-llm-proxy#readme)
- 🐛 [Issue Tracker](https://github.com/sami-projects/sami-llm-proxy/issues)
- 💬 [Discussions](https://github.com/sami-projects/sami-llm-proxy/discussions)

## Links

- 🐳 [Docker Hub](https://hub.docker.com/r/samiapp/sami-llm-proxy)
- 📦 [GitHub Repository](https://github.com/sami-projects/sami-llm-proxy)
