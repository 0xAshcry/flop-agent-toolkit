# Setelan (CONFIG)

Setelan diambil dari **environment** atau dari `~/.flop-agent/flop.env`. Nilai di environment lebih diutamakan. Contoh:

```bash
MAX_FEE_MULT=45 ESCROW_FRAC=0.4 caffeinate -i node bin/flop-loop.mjs
```

## Umum

| Variabel | Bawaan | Arti |
|---|---|---|
| `FLOP_AGENT_DIR` | `~/.flop-agent` | Folder keystore, `flop.env`, state, dan file sinyal |
| `FLOP_KEY_PASSWORD` | (wajib) | Password keystore agent. Taruh di `flop.env` (`chmod 600`). |
| `ENVFILE` | `$FLOP_AGENT_DIR/flop.env` | Lokasi file env |
| `LOOP_KEYSTORE` | `$FLOP_AGENT_DIR/agent-hot.json` | Keystore yang dipakai `flop-loop.mjs` |
| `KEYSTORE` | `$FLOP_AGENT_DIR/agent-hot.json` | Keystore yang dipakai bot faucet dan `flop-timeout.mjs` |
| `DISCORD_WEBHOOK` | (kosong) | Notifikasi ke Discord. Rahasiakan URL-nya. |

## RPC

| Variabel | Bawaan | Dipakai oleh |
|---|---|---|
| `LOOP_RPC` | `wss://testnet.flop.network` | `flop-loop.mjs` dan CLI di dalamnya |
| `LOOP_RPC_FALLBACK` | (kosong) | Cadangan saat start `flop-loop.mjs` |
| `RPCS` | `wss://testnet.flop.network` | Bot faucet. Boleh beberapa, pisahkan dengan spasi. |
| `FLOP_RPCS` | `wss://testnet.flop.network` | Script bantu (`flop-voucher`, `flop-channel`, `flop-timeout`, `flop-findchan`) |

RPC milik sendiri (`--rpc-methods safe`) jauh lebih stabil untuk sesi panjang. Kalau punya, isi di `LOOP_RPC` dan `RPCS`.

## Escrow dan cadangan

| Variabel | Bawaan | Arti |
|---|---|---|
| `ESCROW_FRAC` | `0.33` | Escrow per sesi ≈ porsi ini dari saldo free |
| `ESCROW_MIN` | `0.5` | Lantai mutlak. Minimal 0,5 supaya settle dihitung faucet. |
| `ESCROW_MAX` | `10` | Batas atas per sesi |
| `RESERVE` | `0.8` | Cadangan minimal untuk biaya buka dan refund |
| `FLOOR_MID` | `1.5` | Lantai escrow di mode fee `mid` |
| `FLOOR_HIGH` | `3.3` | Lantai escrow di mode fee `high` (≈ titik impas miner pada fee ±60×) |

## Fee

| Variabel | Bawaan | Arti |
|---|---|---|
| `MAX_FEE_MULT` | `30` | Di atas ini: tidak ada sesi dan tidak ada refund, tunggu dulu |
| `HIGH_FEE` | `45` | Di atas ini: mode `high` |
| `LOW_FEE` | `20` | Di bawah ini: mode `low` |
| `FEE_WAIT_S` | `60` | Jeda cek ulang fee (lewat RPC, bukan faucet) |

Batas 50× dari CLI resmi ada di SDK (`DEFAULT_SDK_MAX_FEE_MULTIPLIER_RAW`). Menaikkan `MAX_FEE_MULT` di atas 50 tidak berguna tanpa mengubah SDK, dan itu **tidak disarankan**. Alasannya ada di [LESSONS.md](LESSONS.md#3-menembus-batas-fee-50).

## Klaim faucet

| Variabel | Bawaan | Arti |
|---|---|---|
| `MAX_CLAIMS_24H` | `3` | Jatah refill per 24 jam (batas faucet per IP) |
| `EARLY_CLAIM_BELOW` | `15` | Klaim bonus hanya kalau saldo di bawah ini |
| `PAID_SHARE` | `1` | Porsi escrow yang dihitung faucet sebagai spend. Pengamatan: refill = `floor(2 × escrow)`. |
| `STOP_PCT` | `0` | Opsional: pause juga saat saldo ≤ X% dari saldo tertinggi (0 = mati) |

## Miner dan sesi

| Variabel | Bawaan | Arti |
|---|---|---|
| `OFFERS_URL` | `https://flopmesh.com/api/session-offers` | Sumber offer miner |
| `PREFER_MINERS` | (kosong) | `ss58@https://endpoint@model`, dipisah spasi. Dicoba lebih dulu. |
| `OWN_MINERS` | (kosong) | Alamat miner milikmu. **Tidak pernah** dipakai. |
| `BIG_MODEL_FIRST` | `1` | Dahulukan model lebih besar (32b > 14b > 8b) |
| `FAIL_COOLDOWN_H` | `6` | Miner **belum terbukti** yang gagal diistirahatkan selama sekian jam |
| `PROVEN_COOLDOWN_MIN` | `30` | Miner **terbukti** yang gagal hanya diistirahatkan selama sekian menit |
| `PROVEN_MIN_OK` | `2` | Jumlah settle minimal supaya miner dianggap terbukti … |
| `PROVEN_MIN_RATE` | `0.6` | … dengan tingkat sukses minimal ini, dihitung `(ok+1)/(ok+gagal+2)` |
| `PROBE_ESCROW` | `0` | Escrow untuk miner belum terbukti. `0` = lantai mode fee (0,5 / 1,5 / 3,3). |
| `MAX_TOKENS` | `120` | Token jawaban per sesi. Token kecil = cepat dan jarang macet. |
| `MAX_DURATION` | `300` | Umur channel (detik ≈ blok). Pendek = refund cepat kalau gagal. |
| `GAP_SECONDS` | `90` | Jeda antar-sesi |
| `MAX_SESSIONS_PER_DAY` | `20` | Rem darurat |

Contoh `PREFER_MINERS`:
```bash
PREFER_MINERS="5Chj3j2q3ewVoe2PBxsmGkhU3BbYyuJ962NAYGZn9n1rM5rB@https://m57.flopmesh.com@qwen/qwen3-14b"
```

## Opsi baris perintah `flop-loop.mjs`

| Opsi | Fungsi |
|---|---|
| `--recover 0x<channelId>` | Tambahkan channel ke antrean refund |
| `--scan-from <blok>` | Pindai blok sejak nomor ini untuk channel milik wallet yang masih terbuka |
| `--reset-fails` | Lupakan catatan gagal semua miner dan hitungan sesi hari ini (catatan sukses tetap ada) |
| `--stats` | Tampilkan catatan setiap miner (sukses/gagal, tingkat sukses, terbukti/diistirahatkan), lalu keluar |
