# MyQRLWallet

A modern, secure web wallet for the Quantum Resistant Ledger's QRL 2.0 blockchain. Built with React 19 and featuring quantum-resistant security, mobile app integration, and ERC20/QRC20 token support.

**Live**: [qrlwallet.com](https://qrlwallet.com)

## Features

- **Quantum-Resistant Security** - Built on QRL's post-quantum cryptography (ML-DSA-87/Dilithium)
- **Account Management** - Create accounts, import via mnemonic or hex seed, connect extension wallets
- **PIN Authentication** - Encrypted seed storage with PIN protection
- **Token Support** - Create and manage ERC20/QRC20 tokens via factory contract
- **Token Discovery** - Automatic detection of tokens held by your address
- **Multi-Network** - Testnet and Mainnet support
- **Mobile App Integration** - Native features when running in [MyQRLWallet App](https://github.com/DigitalGuards/myqrlwallet-app)
- **dApp Connect** - Pair with web dApps by scanning a `qrlconnect://` QR code in the mobile app or tapping a deep link. Handshake and session management run through the [`@qrlwallet/connect`](https://github.com/DigitalGuards/myqrlwallet-connect) SDK with a post-quantum key exchange (ML-KEM-768) and an E2E-encrypted relay channel.
- **Responsive Design** - Works on desktop and mobile browsers

## Getting Started

### Prerequisites

- Node.js 18.x or later
- npm 9.x or later

### Installation

```bash
git clone https://github.com/DigitalGuards/myqrlwallet-frontend.git
cd myqrlwallet-frontend
npm install
```

### Configuration

```bash
cp .env.example .env
```

Edit `.env` with your settings:

- `VITE_RPC_URL_*` - QRL blockchain RPC endpoints
- `VITE_SERVER_URL_*` - Backend API endpoints
- `VITE_CUSTOMERC20FACTORY_ADDRESS` - Token factory contract address
- `VITE_DEPLOYER` - Factory deployer account
- `VITE_WALLET_PROFILE=v3-private` plus `VITE_V3_*` - the v3 testnet build
- `VITE_MAINNET_*` - dormant QRL 2.0 mainnet. The build lists a mainnet only
  when both `VITE_MAINNET_CHAIN_ID` and `VITE_MAINNET_GENESIS_HASH` are set;
  one without the other, or a value equal to the testnet pin, fails the build.
  USD values show only on this pinned, verified mainnet.
- `VITE_DEFAULT_NETWORK` - `testnet` (default) or `mainnet`, the network a
  web build starts on
- `VITE_V3_NATIVE_NETWORK` - `testnet` (default) or `mainnet`. Native builds
  (desktop renderer, app-embedded document) list only this network.

Never place seeds, mnemonics, private keys, or credentials in a `VITE_*`
variable. Vite embeds that namespace in client assets.

### Development

```bash
npm run dev         # Localhost (127.0.0.1:5173)
npm run dev:lan     # LAN access (0.0.0.0:5173)
```

### Build

```bash
npm run build       # TypeScript check + production build
npm run preview     # Preview production build
npm run lint        # ESLint with zero warnings policy
npm run typecheck   # Check app and build-tool TypeScript
npm test            # Run tests
```

The lint ratchet in `config/eslint.config.js` lists all remaining findings as exact file/rule pairs, including tests, and only shrinks. After fixing a pair, run `npm run lint:ratchet:update`; CI runs `npm run lint:ratchet` to reject new pairs, stale entries, and noncanonical formatting. Its first pass matches `npm run lint`, so CI lints the tree once.

## Languages

The renderer supports English, German, Spanish, Russian and Simplified Chinese on the first converted screens. Choose a language in Settings. See [the localization guide](docs/I18N.md) for catalog structure, terminology, checks and the remaining areas.

## Docker Deployment

### Build Image

```bash
docker build -t myqrlwallet-frontend:latest \
  -f deploy/Dockerfile \
  --build-arg VITE_RPC_URL_PRODUCTION=https://qrlwallet.com/api/qrl-rpc \
  --build-arg VITE_SERVER_URL_PRODUCTION=https://qrlwallet.com/api \
  --build-arg VITE_EXPLORER_URL_PRODUCTION=https://shorscan.com \
  .
```

### Run Container

```bash
docker run -d -p 8080:8080 myqrlwallet-frontend:latest
```

The container:

- Uses `nginx-unprivileged` (runs as non-root, UID 101)
- Serves on port 8080
- Includes health check at `/health`
- Has gzip compression and security headers configured

## Kubernetes Deployment

Kubernetes manifests are provided in the `deploy/k8s/` directory.

### Prerequisites

- Kubernetes cluster with nginx-ingress controller
- cert-manager for TLS certificates

### Deploy

```bash
# Apply all manifests
kubectl apply -k deploy/k8s/

# Or apply individually
kubectl apply -f deploy/k8s/namespace.yaml
kubectl apply -f deploy/k8s/deployment.yaml
kubectl apply -f deploy/k8s/service.yaml
kubectl apply -f deploy/k8s/hpa.yaml
kubectl apply -f deploy/k8s/ingress.yaml
kubectl apply -f deploy/k8s/certificate.yaml
kubectl apply -f deploy/k8s/cluster-issuer.yaml  # Once per cluster
```

### Manifests

| File                  | Description                                    |
| --------------------- | ---------------------------------------------- |
| `namespace.yaml`      | Creates `myqrlwallet` namespace                |
| `deployment.yaml`     | 2 replicas with health checks, resource limits |
| `service.yaml`        | ClusterIP service (port 80 → 8080)             |
| `hpa.yaml`            | Horizontal Pod Autoscaler (2-10 replicas)      |
| `ingress.yaml`        | nginx ingress with TLS, routes `/` and `/api`  |
| `certificate.yaml`    | Let's Encrypt TLS certificate                  |
| `cluster-issuer.yaml` | Let's Encrypt ClusterIssuer                    |

## CI/CD

The GitHub Actions workflow (`.github/workflows/ci.yml`):

1. **On pull requests into dev and main**: runs the full gate once: audit, lint ratchet, typecheck, tests, build, boot smoke, the web and embedded language smokes, and the approval visibility smoke when a pull request changes approval paths or targets main. The required check is `lint-and-build (22.22.x)`.
2. **Every Monday at 03:00 UTC (on dev) and on manual dispatch**: runs the same full gate, including the approval visibility smoke.
3. **On push to main and on manual dispatch**: builds and pushes the Docker image to GitHub Container Registry. The Kubernetes deploy job is disabled.

Both CI and embedded builds run `node scripts/audit-gate.mjs` immediately after dependency installation. The gate rejects high or critical production advisories unless `audit-allowlist.json` supplies a matching reason and an unexpired exception.

`npm run typecheck` checks the app config and the build-tool config (`config/vite.config.ts` and the files it imports) with emission disabled, keeping declarations and TypeScript build metadata out of the source tree.

### Image Tags

- `ghcr.io/<owner>/myqrlwallet-frontend:latest` - Latest main branch
- `ghcr.io/<owner>/myqrlwallet-frontend:main-<sha>` - Specific commit
- `ghcr.io/<owner>/myqrlwallet-frontend:dev` - Dev branch, when the workflow is dispatched there

### Required GitHub Configuration

**Variables** (Settings → Secrets and variables → Actions → Variables):

- `VITE_RPC_URL_PRODUCTION`
- `VITE_SERVER_URL_PRODUCTION`
- `VITE_EXPLORER_URL_PRODUCTION`
- `VITE_CUSTOMERC20FACTORY_ADDRESS`
- `VITE_DEPLOYER`

**Secrets**:

- `KUBECONFIG` - Base64-encoded kubeconfig for deployment

## Technology Stack

| Category   | Technology                  |
| ---------- | --------------------------- |
| Framework  | React 19 + TypeScript       |
| Build      | Vite 7                      |
| Styling    | TailwindCSS 4 + Shadcn/ui   |
| State      | MobX                        |
| Routing    | React Router 7              |
| Blockchain | @theqrl/web3                |
| Container  | nginx-unprivileged (Alpine) |

`@theqrl/web3` is pinned to an exact version (`2.0.0`). An upgrade changes
what the wallet signs and how it reads node errors, so bump it deliberately
and run the full gate set.

`package.json` keeps one override for it,
`"@theqrl/web3-validator": { "zod": "$zod" }`. It is a dedupe guard. The
validator pins zod exactly, and `src/utils/zodJitless.ts` switches zod's JIT
compiler off only in the zod copy it imports. The override hands the
validator the app's own `zod` range, so npm installs a single copy and the
setting also reaches the validator's schemas, which keeps the strict CSP free
of `new Function` probes. The app's range starts at the validator's pin
(`^4.6.7`). `npm ls zod` must show one version.

The `@theqrl/mldsa87`, `@theqrl/wallet.js` and `@theqrl/qrl-cryptography`
overrides went away with web3 2.0.0, which pins those hardened releases
itself. Web3 still pins them exactly, so a crypto patch release published
before the next web3 release needs a temporary override again.

## Project Structure

```
src/
├── abi/                    # Contract ABIs
├── components/
│   ├── NativeAppBridge.tsx # Mobile app message handler
│   ├── SEO/                # Meta tags
│   ├── UI/                 # Shadcn/ui components
│   └── Core/
│       ├── Header/         # Logo, NavBar, AccountBadge
│       ├── Body/           # Feature pages
│       │   ├── AccountList/
│       │   ├── AccountDetails/
│       │   ├── Transfer/
│       │   ├── Tokens/
│       │   ├── CreateToken/
│       │   ├── ImportAccount/
│       │   ├── Settings/
│       │   └── Support/
│       └── Footer/
├── config/                 # Network configuration
├── constants/              # Token lists, chains
├── hooks/                  # React hooks
├── router/                 # React Router config
├── stores/                 # MobX stores (qrlStore, settingsStore)
└── utils/
    ├── crypto/             # Encryption utilities
    ├── extension/          # Wallet extension detection
    ├── formatting/         # Address/number formatting
    ├── storage/            # localStorage helpers
    ├── web3/               # Blockchain utilities
    └── nativeApp.ts        # Mobile app bridge
```

## Mobile App Integration

When running inside the [MyQRLWallet App](https://github.com/DigitalGuards/myqrlwallet-app), the web wallet detects the native context via User-Agent and enables additional features:

- **QR Scanner** - Native camera for scanning addresses
- **Device Login** - Face ID / Touch ID / PIN / pattern for wallet unlock
- **Auto-Lock** - App locks when backgrounded, requires re-auth on return
- **Haptic Feedback** - Native device vibration
- **Native Share** - System share sheet
- **Secure Storage** - Seeds backed up in device SecureStore (iOS Keychain / Android Keystore)

## dApp Connect

The wallet pairs with web dApps over an E2E-encrypted relay channel driven by [`@qrlwallet/connect`](https://github.com/DigitalGuards/myqrlwallet-connect). The dApp publishes a `qrlconnect://` URI (rendered as a QR code or a mobile deep-link button), the wallet joins the channel, and all subsequent dApp ↔ wallet traffic (account requests, transaction signing, `accountsChanged` events) flows encrypted end-to-end.

**Entry points** : one of:

- **QR scan from the mobile app**: tapping "Scan dApp" in MyQRLWallet App opens the native camera; the URI is forwarded to the web wallet as `DAPP_URI`.
- **Deep link**: tapping a `qrlconnect://…` link in the mobile browser opens MyQRLWallet App, which forwards the URI to the web wallet.
- **Paste in desktop**: on desktop, a user can paste a `qrlconnect://…` URI into the wallet's dApp Connect screen directly.

**Approval UX** is rendered in the web wallet only : a single source of truth for session approval, signing prompts, and disconnect. The mobile shell is a passive transport.

**Handshake**: post-quantum key exchange (ML-KEM-768) + fingerprint verification against the PK the dApp published to the relay. SYN / SYNACK / ACK is idempotent (duplicate or late messages don't double-connect).

**Session lifecycle**: stored in `localStorage` for auto-reconnect across browser refresh and app relaunch. Either side can disconnect. When the dApp leaves the relay channel, the wallet still shows it as connected for 90 seconds, which covers a page reload. After that, a pairing with an approved account is remembered for 24 hours from when the dApp was last there: the wallet waits in the channel and sends nothing, and the dApp's page connects again without a new code. Once the two have not met for 24 hours the pairing is over, whichever of them was closed: the wallet ends it at its next start or reconnect, also when the dApp's page is open by then. At most five dApps that are away are remembered, and none for longer than 7 days after the pairing was made. A dApp that is open at that moment goes on until its page is closed. A pairing without an approved account ends after the 90 seconds, and the web wallet remembers no dApp once it has no account any more.

**Two tabs of the web wallet**: one tab holds all pairings. A tab that is asked to pair a new dApp asks that tab to hand them over, which it does unless a dApp is in use there. When the tab with the pairings closes, another one takes them back as soon as somebody looks at it. The relay can refuse a wallet page for a moment, while it still holds the connection of one that has just closed, so a refused pairing is tried again after 1, 5 and 45 seconds.

**Coming back**: a wallet that lost its connection to the relay tries again by itself, with waits that grow to more than half a minute. When the phone app or the wallet's tab comes to the front, or the computer is online again, it tries at once: a dApp's page looks for its wallet for 12 seconds only.

See [`src/services/dappConnect/`](src/services/dappConnect/) for the wallet-side service, [`DigitalGuards/myqrlwallet-connect`](https://github.com/DigitalGuards/myqrlwallet-connect) for the SDK consumed by dApps.

**End-to-end harness.** Delivery bugs that only appear when a real relay, a real
SDK and the wallet service disagree about state are hard to reach from unit
tests. They can be reproduced in one Node process, with no emulator and no
network, because all three are plain JavaScript:

1. Create a scratch directory with a `tsconfig.json` that maps `@/*` to this
   repo's `src/`, and `@/stores/store` plus `@/utils/nativeApp` to local stubs
   (the service needs an active account and a no-op native bridge, nothing
   else).
2. Start the relay in-process from a checkout of `myqrlwallet-backend`
   (`createRelayServer` in `src/relay/relayServer.ts`) on an ephemeral port.
3. Install browser shims for `localStorage`, `navigator.locks`, `window` and
   `document`.
4. Import the built SDK from a checkout of `myqrlwallet-connect`
   (`dist/index.mjs`) as the dApp side, and `DAppConnectService` as the wallet
   side, then drive a pairing over a `qrlconnect://` URI and a
   `qrl_sendTransaction`.
5. Assert on whether the SDK's request promise settles, on the stored
   `keyExchange` counters, and on whether the session survived.

Useful variations, each of which was a real defect: answering inside the rejoin
window, a relay that refuses the rejoin for a while, and a sealed frame parked
by a socket that died between its checkpoint and its send. This is not part of
`npm test`, because it needs checkouts of the other two repositories.

## Related Projects

- [myqrlwallet-backend](https://github.com/DigitalGuards/myqrlwallet-backend) - API server (RPC proxy, support email, tx history, dApp Connect relay)
- [myqrlwallet-app](https://github.com/DigitalGuards/myqrlwallet-app) - React Native mobile app (native QR scanning, `qrlconnect://` deep-link handler, SecureStore seed backup)
- [myqrlwallet-connect](https://github.com/DigitalGuards/myqrlwallet-connect) - `@qrlwallet/connect` npm SDK that dApps use to pair with MyQRLWallet
- [QRC20-Factory](https://github.com/DigitalGuards/QRC20-Factory) - Hyperion contracts + deploy scripts for the custom QRC20 token factory consumed by the Create Token flow
- [QuantaPool](https://github.com/DigitalGuards/QuantaPool) - Liquid staking protocol

## Security

- Client-side transaction signing only
- PIN-encrypted seed storage in localStorage
- No private keys sent to server
- Extension wallets handle their own signing
- Automatic session expiration

## Links

- [QRL Website](https://www.theqrl.org/)
- [QRL Documentation](https://docs.theqrl.org/)
- [Block Explorer (ShorScan)](https://shorscan.com)
- [Twitter](https://x.com/DigitalGuards)

## Contributing

1. Fork the repository
2. Create your feature branch (`git checkout -b feature/amazing-feature`)
3. Commit your changes (`git commit -m 'Add amazing feature'`)
4. Push to the branch (`git push origin feature/amazing-feature`)
5. Open a Pull Request

## License

MIT License - see LICENSE file for details.
