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
| `LOOP_RPC_FALLBACK` | `wss://flop-testnet-rpc.publicnode.com` | Cadangan saat start `flop-loop.mjs` (boleh beberapa, pisahkan dengan spasi). Setiap RPC dicek genesis-nya; yang bukan FLOP Testnet dilewati. |
| `RPCS` | `wss://testnet.flop.network` | Bot faucet. Boleh beberapa, pisahkan dengan spasi. |
| `FLOP_RPCS` | `wss://testnet.flop.network` | Script bantu (`flop-voucher`, `flop-channel`, `flop-timeout`, `flop-findchan`) |

RPC milik sendiri (`--rpc-methods safe`) jauh lebih stabil untuk sesi panjang. Kalau punya, isi di `LOOP_RPC` dan `RPCS`.

## Escrow dan cadangan

| Variabel | Bawaan | Arti |
|---|---|---|
| `ESCROW_FRAC` | `0.33` | Escrow per sesi ≈ porsi ini dari saldo free |
| `ESCROW_MIN` | `0.52` | Lantai mutlak. v10.4: 0,52 karena miner menerima ±85%, dan refill butuh ≥ 0,425 dibayar ke miner. |
| `ESCROW_MAX` | `6` | Batas atas per sesi. Data: escrow 6 lebih murah per voucher daripada 2, dan kerugian saat gagal lebih kecil daripada 10. |
| `RESERVE` | `0.8` | Cadangan minimal untuk biaya buka dan refund, **per sesi yang sedang jalan** (v7) |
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
| `REFILL_MIN_PAID` | `0.425` | v10.2: refill baru diminta kalau grant terakhir sudah membayar miner independen sebanyak ini (FLOP) |
| `MINER_SHARE` | `0.85` | Bagian escrow yang diterima miner (untuk menghitung syarat di atas) |
| `FAUCET_CAP_24H` | `100` | v10.2: batas FLOP dari faucet per wallet per 24 jam bergulir |
| `TESTED_CLI` | `0.12.2` | Versi `flop` CLI yang diuji; loop memberi peringatan kalau berbeda |
| `EARLY_CLAIM_BELOW` | `15` | Klaim bonus hanya kalau saldo di bawah ini |
| `PAID_SHARE` | `1` | Porsi escrow yang dihitung faucet sebagai spend. Pengamatan: refill = `floor(2 × escrow)`. |
| `STOP_PCT` | `0` | Opsional: pause juga saat saldo ≤ X% dari saldo tertinggi (0 = mati) |
| `FAUCET` | `builtin` | `builtin`: loop mengklaim refill sendiri (v9). `bot`: serahkan ke `flop-faucet-loop.zsh` lewat `claim-gate`/`claim-now`. Jangan jalankan keduanya bersamaan. |
| `FAUCET_BUSY_S` | `180` | Faucet sibuk / "not forwarded": coba lagi setelah sekian detik + acak 0–60 |
| `FAUCET_EMPTY_S` | `900` | Faucet resmi kehabisan dana (`FAUCET_NOT_OPEN`, `low_balance`): cek lagi setelah sekian detik |
| `FAUCET_UNKNOWN_S` | `1860` | Hasil klaim tidak pasti: cek ulang dengan **nonce yang sama** setelah sekian detik |

### Penjaga saldo (v9)

| Variabel | Bawaan | Arti |
|---|---|---|
| `REFUND_KEEP_X` | `1.5` | Simpan sekian kali fee refund (dibaca dari chain) untuk setiap channel yang mungkin perlu refund: yang sedang jalan, yang di antrean, dan sesi baru |
| `RESERVE` | `0.8` | Batas bawah cadangan per channel |

Fee buka channel diukur dari sesi sebelumnya (saldo turun dikurangi escrow) dan diskalakan ke fee multiplier saat ini.

## Miner dan sesi

| Variabel | Bawaan | Arti |
|---|---|---|
| `OFFERS_URL` | `https://flopmesh.com/api/session-offers` | Sumber offer miner |
| `PREFER_MINERS` | (kosong) | `ss58@https://endpoint@model`, dipisah spasi. Dicoba lebih dulu. |
| `OWN_MINERS` | (kosong) | Alamat miner milikmu. **Tidak pernah** dipakai. |
| `MODEL_RANK` | `qwen/qwen3-8b,qwen/qwen3-14b,qwen/qwen3-4b,qwen/qwen3-32b-fp8` (v8) | Model yang dipakai, urut dari yang paling diutamakan. Offer model lain dilewati. Kosongkan untuk menerima model apa pun. |
| `FAIL_COOLDOWN_H` | `6` | Miner **belum terbukti** yang gagal diistirahatkan selama sekian jam |
| `PROVEN_COOLDOWN_MIN` | `30` | Miner **terbukti** yang gagal hanya diistirahatkan selama sekian menit |
| `PROVEN_MIN_OK` | `2` | Jumlah settle minimal supaya miner dianggap terbukti … |
| `PROVEN_MIN_RATE` | `0.6` | … dengan tingkat sukses minimal ini, dihitung `(ok+1)/(ok+gagal+2)` |
| `PROBE_ESCROW` | `0` | Escrow untuk miner belum terbukti. `0` = lantai mode fee (0,5 / 1,5 / 3,3). |
| `SESSION_TURNS` | `1` | v10: jumlah turn per channel. `>1` memakai `LongSession` SDK (satu fee open untuk semua turn, Gn tumbuh per turn). Disarankan `4`. |
| `LONG_PROMPT` | `same` | v10.1: `same` = prompt penuh yang sama tiap turn; `chat` = pertanyaan lanjutan |
| `LONG_PROMPT_CHARS` | `110000` | Panjang prompt mode `same` (≈ chars/3,6 token). Jaga di bawah batas konteks model (Qwen3-14B 40.960 token). |
| `LONG_ESCROW` / `LONG_ESCROW_MAX` | `0.52` / `1` | Escrow mode long; miner dengan minimum offer di atas MAX dilewati |
| `LAST_SHOT` / `LAST_SHOT_RESERVE` | `0` / `0.02` | v10.4.3: `1` = buka satu sesi minimum hampir tanpa cadangan untuk membuka syarat refill faucet. Kalau sesi gagal, escrow-nya terkunci sampai fee turun. |
| `FINALIZE_MAX_FEE` | `1` | v10.4.2: biaya maksimum (FLOP) untuk `finalize` channel yang sedang settling. |
| `FLOP_DOCTOR_URL` | `https://flop-miner-doctor.vercel.app` | v10.4: feed publik flop-miner-doctor (ide dari flop_farmOS by @frianowzki). Dipakai untuk melewati miner penuh, ranking OPTIMAL/READY, batas turn dari `channelCeilingGn`, dan audit agent (refill gate, channel macet). `""` = mati. |
| `HAUL_MODE` | `short` | v10.4: `volume` = 12–48 turn (profil `volume` di haul.json). v10.3: `long` = long-haul. Jumlah turn per sesi direncanakan per offer: `min(maxTurns offer, max_turns, yang bisa dibiayai saldo)`. Bisa juga lewat `~/.flop-agent/haul.json` (`"mode": "long"`). Ganti mode perlu restart. |
| `HAUL_MIN_TURNS` / `HAUL_MAX_TURNS` | `20` / `400` | Offer yang hanya muat di bawah min dilewati; max maksimal 1024. Dibaca ulang tiap loop dari `haul.json` (`long.min_turns`, `long.max_turns`). |
| `HAUL_ESCROW_CAP` | `10` | Escrow maksimum per sesi long-haul. Escrow = `turns × Gn/turn × 2e-8 × 1,05` (voucher + 5%), minimal `LONG_ESCROW` dan `minEscrow × 1,05`. |
| `HAUL_SEC_PER_TURN` | `20` | Perkiraan detik per turn, untuk jendela channel dan timeout (`turns × detik + 1800`, jendela maks 4 jam). |
| `HAUL_FILE` | `~/.flop-agent/haul.json` | Lokasi file konfigurasi long-haul (contoh: `config/haul.example.json`). |
| `LONG_TIMEOUT` | `2400` | Batas total satu long session (termasuk menunggu allowance sebelum close) |
| `LONG_CAP_WAIT_S` | `120` | Lama menunggu kapasitas miner kosong sebelum dilewati |
| `MODEL_ONLY` | *(kosong)* | Hanya model ini, dipisah koma (contoh `qwen/qwen3-14b`). Kosong = semua. |
| `MAX_TOKENS` | `1024` (`32` bila `SESSION_TURNS>1`, v10.2) | Token jawaban per sesi. Output adalah bagian paling lambat bagi miner; 2048 + thinking sering timeout (v9.1). |
| `CONTEXT_CHARS` | `16000` | Panjang potongan dokumen per sesi (≈ 4K token). Token input ikut dihitung sebagai Gn dan cepat diproses miner. `0` = tanpa konteks. |
| `LOOP_CONTEXT_DIR` | *(kosong)* | Folder dokumen untuk konteks (.md/.txt/.js/.mjs/.py/.json, maks 2 tingkat). Kosong = kode loop ini sendiri. Baris mirip kunci/password selalu dibuang. |
| `GN_CAP_SESSION` | `250000` | Batas perkiraan Gn per sesi (usulan issue #3326). Konteks dipotong supaya muat. `0` = tanpa batas. |
| `GN_PER_TOKEN` | `32` | Perkiraan Gn per token (Qwen3-14B: 1M Gn ≈ 31K token) |
| `MIN_TOKENS` | `256` (`16` bila `SESSION_TURNS>1`; tidak pernah di atas `MAX_TOKENS`) | Batas bawah saat token sebuah miner dipotong karena jatah terkalibrasinya kurang |
| `LOOP_PROMPTS_FILE` | *(kosong)* | File berisi tugas sendiri, satu per baris (konteks dokumen ditempel di bawahnya). Kosong = 6 tugas bawaan. |
| `ESCROW_MODE` | `auto` | `auto`: rencana saldo selama refill faucet ≈ 2 × escrow settle, pindah ke minimum offer kalau aturan faucet berubah. `plan`: selalu rencana saldo. `min`: selalu minimum offer miner. |
| `MAX_DURATION` | `300` | Umur channel (detik ≈ blok). Pendek = refund cepat kalau gagal. |
| `SESSION_TIMEOUT` | `600` | CLI dihentikan setelah sekian detik (minimal `MAX_DURATION`+60). Lebih panjang = lebih banyak settle yang lambat tertangkap. |
| `MAX_SESSIONS_PER_DAY` | `60` | Rem darurat (dihitung sendiri oleh loop, bukan aturan resmi) |

## Paralel (v7)

| Variabel | Bawaan | Arti |
|---|---|---|
| `PARALLEL` | `2` | Jumlah sesi yang jalan bersamaan, masing-masing ke miner berbeda |
| `STAGGER_S` | `60` | Jarak minimal antara dua sesi yang dimulai |
| `OPEN_HOLD_S` | `30` | Setelah sesi dimulai, wallet tidak mengirim transaksi lain selama sekian detik (mencegah tabrakan nonce) |
| `REFUND_POLL_S` | `30` | Seberapa sering antrean refund di latar belakang dicek |
| `REFUND_BATCH` | `16` | Maksimal refund dalam satu `utility.batchAll` (v8). `1` = satu per transaksi. |

## Pembukaan channel dan tracker (v8)

| Variabel | Bawaan | Arti |
|---|---|---|
| `SESSION_VIA` | `offer` | `offer` (bawaan v10.2): hanya offer bertanda tangan; kalau tidak ada yang cocok, tidak ada channel yang dibuka. `auto`: offer kalau cocok, kalau tidak jatuh ke `force` (lebih mahal, perlu pemulihan). `force`: perilaku lama (miner harus `ack` dulu). |
| `FLOP_INDEXER_URL` | `https://mailbox.testnet.flop.network` | Indexer offer resmi untuk `--via auto/offer` |
| `TRACKER_URL` | `https://flop.trackingport.com/api/miners` | Statistik settle publik per miner. Kosongkan untuk mematikan. |
| `TRACK_MIN_RATE` | `0.7` | Tingkat sukses 24 jam di tracker yang dianggap "bagus" |
| `TRACK_BAD_RATE` | `0.4` | Miner yang belum terbukti untukmu dilewati kalau di tracker suksesnya di bawah ini (minimal 20 channel dibuka) |
| `NO_THINK` | `1` | Tambahkan `/no_think` ke prompt Qwen. Sempat dimatikan di v9.1, dinyalakan lagi di v9.2 karena thinking panjang membuat sesi timeout. |

Kalau CLI `flop` kamu terlalu lama dan belum kenal `--via auto` atau `--indexer`, loop otomatis kembali ke `--via force` dan mencatatnya di log. Perbarui dengan `npm i -g @flop-labs/cli@latest`.

Mulai dengan `PARALLEL=2`. Semua sesi memakai wallet yang sama, jadi makin banyak sesi paralel, makin besar juga fee yang terbakar kalau beberapa gagal bersamaan.

Contoh `PREFER_MINERS`:
```bash
PREFER_MINERS="5Chj3j2q3ewVoe2PBxsmGkhU3BbYyuJ962NAYGZn9n1rM5rB@https://m57.flopmesh.com@qwen/qwen3-14b"
```

## Opsi baris perintah `flop-loop.mjs`

| Opsi | Fungsi |
|---|---|
| `--recover 0x<id> [0x<id> …]` | Tambahkan satu atau beberapa channel ke antrean refund. Refund ditunda selama fee refund ≥ 80% escrow-nya. |
| `--scan-from <blok>` | Pindai blok sejak nomor ini untuk channel milik wallet yang masih terbuka |
| `--reset-fails` | Lupakan catatan gagal semua miner dan hitungan sesi hari ini (catatan sukses tetap ada) |
| `--stats` | Tampilkan catatan setiap miner (sukses/gagal, tingkat sukses, terbukti/diistirahatkan), lalu keluar |
