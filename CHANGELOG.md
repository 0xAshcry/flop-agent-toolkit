# Changelog

## 1.5.1 — 2026-12-19 (loop v10.1)
Mengikuti resep long session yang terbukti di chain (Qwen3-14B, 4 turn, prompt ±40K token yang sama tiap turn, 256 token, escrow 0,5 → 7,5 juta Gn, voucher 0,15, settle PAID).
- `LONG_PROMPT=same` (bawaan): setiap turn mengirim **prompt yang sama** yang mengisi sebagian besar konteks model (`LONG_PROMPT_CHARS`, bawaan 110.000 karakter ≈ 30–35K token; batas Qwen3-14B 40.960 token). `chat` = pertanyaan lanjutan v10.
- Rumus Gn kuadratik (`G_n = (2·P·N + 4·d_attn·n_layer·N(N+1)/2)/1e9`, dikalibrasi ke Qwen3-14B) untuk perkiraan, batas sesi (`GN_CAP_SESSION` bawaan 8 juta di mode ini) dan log.
- Escrow mode long = `max(LONG_ESCROW, minimum offer)` (bawaan 0,5); miner yang minta lebih dari `LONG_ESCROW_MAX` (bawaan 1) dilewati. Sebelumnya mengikuti rencana saldo (3,3), padahal voucher dibatasi Gn.
- Gate kapasitas on-chain sebelum open: `free = burst cap − reservasi aktif ≥ rate` (menunggu sampai `LONG_CAP_WAIT_S`), dan `need = Gn/rate ≤ 0,6 × blok jendela`. Gagal gate = tidak dihitung, miner dijeda.
- Turn yang gagal sementara (5xx, timeout, socket) diulang hingga 2× dengan requestId yang sama (tidak bayar dobel). Allowance sebelum close ditunggu oleh `LongSession` sendiri.
- `LONG_TIMEOUT` 2.400 s, `LONG_MIN_OFFER_S` 2.400 s (≈1.200 blok), `LONG_WINDOW_S` 3.600 s.
- `MinerCapacityFullyReserved`, `no live signed offer`, `OfferNonceUsed` tidak dihitung sebagai kesalahan miner.
- Tidak diambil dari resep: multi-wallet (tetap satu wallet) dan scraper situs pihak ketiga.


## 1.5.0 — 2026-12-19 (loop v10)
Long sessions: beberapa turn dalam **satu channel**, memakai `LongSession` dari SDK (`flop session run` selalu 1 turn).
- `SESSION_TURNS` (repo: `1` = perilaku lama; disarankan `4`). Turn 2..N adalah pertanyaan lanjutan atas dokumen yang sama, jadi setiap turn memproses ulang seluruh percakapan: Gn tumbuh per turn, fee open dibayar sekali.
- Jalan sebagai proses anak (`node flop-loop.mjs --long-worker`) yang mengimpor SDK dari instalasi CLI `flop`; hasilnya JSON berformat seperti `flop session run --json`, jadi penjadwal, refund dan statistik tetap sama.
- Batas fee diteruskan langsung ke SDK (`maxFeeMultiplierRaw` dari `MAX_FEE_MULT`): mode long tidak butuh patch batas 50× SDK.
- Bawaan mode long: `MAX_TOKENS=256` per turn, `CONTEXT_CHARS=60000`, `GN_CAP_SESSION=3000000` (dibagi per turn), jurnal per sesi di `<agent dir>/long-journal/`.
- `MODEL_ONLY` (kosong = semua model): hanya model ini yang dipakai, misalnya `qwen/qwen3-14b`. Model yang tidak ada di katalog gateway membuat miner itu dijeda, tanpa dicatat gagal.
- Log per turn (`turn 2/4: Gn …`), Gn nyata per sesi, perkiraan voucher (2e-8/Gn) dan debit nyata; `--stats` menampilkan total Gn dan perkiraan voucher.
- Belum diuji di chain dari lingkungan build (tanpa akses RPC); diuji dengan SDK tiruan. Uji dulu dengan `PARALLEL=1`.


## 1.4.2 — 2026-12-18 (loop v9.2)
v9.1 (jawaban 2048 token + thinking) membuat sesi mentok timeout 600 s. Sementara itu analisis komunitas menunjukkan token input dihitung sama dengan token output, dan ada usulan batas Gn per sesi (issue #3326).
- Prompt sekarang = tugas pendek + potongan dokumen nyata (`CONTEXT_CHARS`, bawaan 16.000 karakter ≈ 4K token). Sumber: `LOOP_CONTEXT_DIR` (.md/.txt/.js/.mjs/.py/.json) atau, bawaan, kode loop ini sendiri. Baris yang mirip kunci/seed/password tidak pernah dikirim.
- 6 tugas bawaan (review, brief, audit, penjelasan awam, checklist, release notes), jawaban < 400 kata. `LOOP_PROMPTS_FILE` tetap bisa dipakai untuk tugas sendiri.
- Batas Gn per sesi `GN_CAP_SESSION` (bawaan 250.000, sesuai usulan #3326) dengan `GN_PER_TOKEN` 32: panjang konteks dipotong otomatis supaya konteks + output tetap di bawah batas.
- Bawaan kembali `MAX_TOKENS=1024` dan `NO_THINK=1`.
- Sesi yang timeout memotong batas token miner itu jadi separuh (minimal `MIN_TOKENS`).
- Log `SETTLED` menampilkan token output dan perkiraan Gn sesi.


## 1.4.1 — 2026-12-18 (loop v9.1)
Menyesuaikan dengan sistem voucher baru (17 Des): voucher Agent sekarang mengikuti inference yang benar-benar dibayar (Gn), bukan besar escrow.
- `MAX_TOKENS` bawaan 2048 (sebelumnya 120). Prompt bawaan diganti 8 permintaan jawaban panjang (~1500 kata); bisa pakai daftar sendiri lewat `LOOP_PROMPTS_FILE` (satu prompt per baris).
- `NO_THINK` bawaan `0`: token "thinking" Qwen juga inference yang dibayar.
- Batas token per miner: kalau miner menolak settle karena jatah terkalibrasinya kurang (`cannot settle within its calibrated lifetime`), loop memotong token miner itu jadi separuh (minimal `MIN_TOKENS`, bawaan 256), memberi jeda, dan **tidak** mencatatnya sebagai kegagalan miner.
- `ESCROW_MODE` (`auto` bawaan, `plan`, `min`). `auto` memeriksa setiap refill: selama refill masih ≈ 2 × escrow yang settle, escrow tetap mengikuti rencana saldo (escrow besar membiayai diri sendiri lewat faucet). Kalau dua refill berturut-turut jauh di bawah itu, loop pindah ke escrow minimum offer miner. `min` langsung memakai minimum offer.
- Log `SETTLED` menampilkan jumlah token dan `finish_reason`; `--stats` menampilkan total token settle, aturan faucet yang terdeteksi, dan batas token per miner.
- Docs: LESSONS #16, CONFIG, ECONOMICS §1 dan §9.


## 1.4.0 — 2026-12-16 (loop v9)
- Balance guard: a session starts only if the balance covers escrow + open fee (measured from earlier opens, scaled to the current multiplier) + a refund reserve for every channel that may need one (running + queued + new). The refund fee is read from the chain (`REFUND_KEEP_X`).
- Built-in faucet lane (`FAUCET=builtin`, default): the loop claims the refill itself when it cannot afford a safe session — waits for the 24 h window, one persisted nonce until a final answer, busy retries every 3–4 min, longer waits while the faucet is empty, reconcile on unknown outcomes — then resumes as soon as the refill lands. `FAUCET=bot` keeps the old claim-gate/claim-now hand-off.
- Warns at start when the separate launchd faucet bot is still running.
- Docs: SCHEMES §14, LESSONS #15, CONFIG faucet and balance guard, README.

## 1.3.0 — 2026-12-15 (loop v8)
- Sessions open with `--via auto` and the official signed-offer indexer (`SESSION_VIA`, `FLOP_INDEXER_URL`); falls back to `--via force` automatically on an older CLI.
- Public settle tracker (`TRACKER_URL`, default flop.trackingport.com): miners settling right now rank first after your proven ones; untested miners with a poor tracked success rate are skipped; active tracked miners with an endpoint become candidates.
- `MODEL_RANK` default now 8b → 14b → 4b → 32b-fp8.
- Batched refunds: due channels go into one `utility.batchAll` (`REFUND_BATCH`, default 16); refunds worth less than ~1.25× their fee share wait; a failed batch falls back to single refunds for 30 min.
- `Settling` channels are finalized after `challengeEnd` and counted as late settles.
- `/no_think` hint on Qwen prompts (`NO_THINK`).
- RPC fallback list with PublicNode; every RPC must report the FLOP Testnet genesis.
- v7.2: `--recover` takes several channel IDs.
- Docs: SCHEMES §13, LESSONS #14, CONFIG, credits.

## 1.2.0 — 2026-12-14 (loop v7)
- Parallel sessions: `PARALLEL` (default 2) sessions at once, at least `STAGGER_S` apart, one per miner.
- Background refund queue: a failed channel no longer blocks the loop; the slot is reused at once.
- Wallet transactions are serialized (`OPEN_HOLD_S` after each session start, refunds in between) to avoid nonce collisions.
- Refund reserve is held per running session.
- `MODEL_RANK` replaces `BIG_MODEL_FIRST`: auto model choice 14b → 8b → 4b → 32b-fp8, other models skipped.
- `SESSION_TIMEOUT` (default 600 s) replaces the fixed `MAX_DURATION`+120 s kill.
- Late-settle detection reads the channel's chain events instead of guessing from the balance.
- Defaults: `ESCROW_MAX` 6 (was 10), `MAX_SESSIONS_PER_DAY` 60 (was 20). `GAP_SECONDS` removed.
- `--stats` shows totals, settles per model and the refund queue; it no longer takes the lock.
- Docs: SCHEMES §12, LESSONS #13, ECONOMICS §8, CONFIG parallel section.

## 1.1.0 — 2026-12-14
- Miner track record (`stats`: ok/fail/last fail) with a smoothed success rate. Proven miners (≥2 settles, ≥60%) get a 30-minute break after a failure instead of 6 hours, and the best record is tried first.
- Probe escrow: untested miners only get the fee-mode floor escrow. Big escrows go to proven miners only.
- Late-settle detection: a channel the miner closed after the CLI gave up, with the escrow not returned, is counted as a settle (spend, vouchers, miner record).
- Refill formula corrected to `floor(2 × settled escrow)` (`PAID_SHARE=1`), confirmed by three real refills.
- `--stats` prints the miner table. `--reset-fails` keeps successes.
- Docs: real-run numbers in ECONOMICS.md, lessons 10–12, v6 miner selection in SCHEMES.md §5.

## 1.0.0 — 2026-12-14
First public release.

- `flop-loop.mjs`: dynamic escrow, fee modes, 3-claims-per-24h strategy, claim gate, ranked miner selection with endpoint check, automatic refunds (timeout / expireForceOpen) with +30-block margin and fee wait, restart scan for interrupted sessions, single-instance lock.
- `flop-faucet-loop.zsh` v3: nonce-safe claims, Cloudflare-friendly random gaps, claim-gate support, no 24 h sleep after a claim.
- Helper scripts: `flop-voucher`, `flop-channel`, `flop-findchan`, `flop-timeout`, `flop-send`.
- Docs: setup, flow diagrams, schemes, economics, config, lessons, troubleshooting.
