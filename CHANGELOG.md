# Changelog

## 1.5.4.3 — 2027-01-02 (loop v10.4.3)
- `LAST_SHOT=1` (default mati): kalau faucet meminta sesi berbayar dulu dan cadangan normal membuat sesi itu mustahil, loop membuka **satu** sesi minimum (0,52 FLOP) hampir tanpa cadangan, begitu fee cukup rendah. Long-haul dimatikan untuk sesi itu. Risiko: kalau miner gagal, escrow terkunci sampai fee turun.
- Log menunjukkan di fee multiplier berapa sesi itu bisa dibuka.
- Loop tidak lagi bergantung pada catatan jawaban faucet untuk keluar dari mode menunggu refill.
- Diuji dengan simulasi keputusan; belum diuji di chain.

## 1.5.4.2 — 2026-12-31 (loop v10.4.2)
- `finalize` channel yang sedang settling tidak lagi menahan refund lain di antrean. Biayanya ±5x timeout (±7,4 FLOP di 100x) dan tidak mengembalikan escrow, jadi hanya dijalankan kalau ≤ `FINALIZE_MAX_FEE` (default 1 FLOP).
- Notifikasi "Send ~8.9 FLOP" untuk finalize yang merugikan dihapus.
- Diuji dengan simulasi antrean refund; belum diuji di chain.

## 1.5.4.1 — 2026-12-29 (loop v10.4.1)
Perbaikan deadlock saldo kecil.
- Channel di antrean refund tidak lagi menahan cadangan 0,8 FLOP per channel. Refund hanya dikirim kalau hasilnya lebih besar dari fee, jadi tidak perlu cadangan. Di v10.4, audit doctor yang memasukkan banyak channel ke antrean membuat loop tidak pernah bisa membuka sesi.
- Kalau faucet menjawab `agent_spend_missing`, loop berhenti menunggu refill begitu satu sesi terjangkau. Sebelumnya loop menunggu refill yang tidak akan datang.
- Batch refund diperkecil otomatis kalau saldo tidak cukup untuk fee seluruh batch.
- Refund channel dari audit doctor tidak lagi salah dihitung sebagai refill faucet.
- Diperiksa dengan `node --check` dan simulasi hitungan; belum diuji di chain.

## 1.5.4 — 2026-12-28 (loop v10.4)
Mengadaptasi temuan baru dari flop_farmOS (https://github.com/frianowzki/flopinowzki, by @frianowzki) dan preset Long-Haul, tetap satu wallet. Ide-idenya ditulis ulang, bukan kode yang disalin.
- **Snapshot gate setelah turn 1.** Chain hanya mau men-settle `snapshot × blok berlalu`. Snapshot ditulis saat channel dibuka (`computeChannel.channelCalibrationSnapshots`). Worker membacanya setelah turn pertama, lalu menghitung `budgetGn = snap × (maxDuration − 120) × 0,85` dan memangkas jumlah turn supaya muat (`auto turns N -> M (snapshot gate)`).
- **Adaptive stop.** Tiap 5 turn, worker membandingkan blok yang tersisa sampai deadline dengan median blok per turn ditambah waktu tunggu allowance. Turn dipangkas, atau sesi berhenti, supaya channel masih sempat ditutup sebelum deadline.
- **flop-miner-doctor** (`FLOP_DOCTOR_URL`, public, read-only, cache 10 menit):
  - Miner dengan `freeSlots = 0` dilewati.
  - Ranking: OPTIMAL > READY > tidak dikenal.
  - Jumlah turn long-haul dibatasi oleh `channelCeilingGn` miner, karena turn lebih dari itu tidak akan dibayar.
  - Saat start dan tiap 30 menit, audit agent dicatat ke log: status refill gate dan channel macet. Channel yang `isRecoverable` dimasukkan ke antrean refund, yang tetap hanya timeout kalau fee-nya layak.
- **Escrow minimum 0,52** (`ESCROW_MIN`, `LONG_ESCROW`; sebelumnya 0,5). Sesi 0,48 hanya membayar miner ±0,408, kurang dari syarat 0,425, sehingga faucet menjawab `403 agent_spend_missing`. Pada 28 Des doctor merekomendasikan 0,52.
- **Profil `volume`** di haul.json (`"mode": "volume"`): 12–48 turn per sesi, escrow cap 3. Lebih banyak settle, risiko per sesi lebih kecil. Profil `long` tidak berubah.
- Tidak diadopsi dari flop_farmOS: farm multi-wallet ("boxes", boxsniper, rebalancer), indexer tambahan untuk forced open, perang tip, dan sesi DeepSeek dengan escrow besar.
- Diperiksa dengan `node --check` dan uji hitungan offline; belum diuji di chain.

## 1.5.3 — 2026-12-28 (loop v10.3)
Long-haul: mengadaptasi preset "FLOP Long-Haul" untuk satu wallet di MacBook.
- `HAUL_MODE=long` (atau `~/.flop-agent/haul.json` dengan `"mode": "long"`, contoh di `config/haul.example.json`). Jumlah turn tiap sesi direncanakan per offer: `min(maxTurns offer, max_turns, yang bisa dibiayai saldo)`; offer yang muat kurang dari `min_turns` dilewati. Batas turn dibaca ulang tiap loop.
- Escrow dihitung dari voucher yang bisa didapat: `turns × Gn/turn × 2e-8 × 1,05`, minimal `LONG_ESCROW` dan `minEscrow × 1,05 + 0,01`, maksimal `HAUL_ESCROW_CAP` (bawaan 10) dan saldo yang aman. Miner yang minta lock jauh di atas voucher (`minEscrow > max(20, voucher × 15)`) dilewati.
- Gate allowance di worker tidak langsung gagal: kalau `need > 0,6 × jendela`, turn dipangkas ke yang masih muat (`auto turns N -> M`), selama tidak di bawah `min_turns`.
- Jendela channel dan timeout mengikuti jumlah turn (`turns × HAUL_SEC_PER_TURN + 1800` detik, jendela maks 4 jam). Log turn diringkas (turn 1, tiap 25, terakhir, retry, auto-trim).
- Tidak diambil dari preset: wallet/box tambahan dan penyeimbang lintas wallet (tetap satu wallet), bypass guard channel aktif, perang tip prioritas, sesi DeepSeek dengan escrow ±100 FLOP.
- Belum diuji di chain; diperiksa sintaksnya saja. Butuh saldo: 20 turn Qwen3-14B ≈ 0,55 FLOP escrow, 400 turn ≈ 10,8 FLOP.

## 1.5.2 — 2026-12-21 (loop v10.2)
Menyesuaikan dengan aturan faucet terbaru dan panduan komunitas (RosieLabs Flop Guide), tetap satu wallet.
- `SESSION_VIA` bawaan sekarang `offer`: kalau tidak ada offer bertanda tangan yang cocok, CLI berhenti sebelum membuka channel. `auto` bisa jatuh ke forced open yang lebih mahal dan perlu pemulihan. "Tidak ada offer" tidak dihitung sebagai kesalahan miner.
- Aturan refill faucet (sejak 17 Des): refill baru diminta kalau grant terakhir sudah membayar miner independen ≥ `REFILL_MIN_PAID` (0,425 FLOP; miner menerima ±85% escrow, `MINER_SHARE`). Klaim pertama tidak terkena syarat ini.
- Batas wallet 100 FLOP per 24 jam bergulir (`FAUCET_CAP_24H`): jumlah setiap refill dicatat (`grants` di state), dan loop menunggu grant tertua keluar dari jendela 24 jam.
- Error faucet baru: `agent_daily_cap` → tunggu sampai jendela 24 jam terbuka; `transfer_failed` → final, tidak ada yang dibayar, klaim berikutnya memakai nonce baru.
- Long session: `MAX_TOKENS` bawaan 32 per turn (sebelumnya 256) dan `MIN_TOKENS` 16. Gn (dan voucher) didominasi prompt, jadi jawaban pendek mempercepat sesi tanpa mengurangi voucher.
- Drain: `touch ~/.flop-agent/loop.drain` → tidak membuka sesi baru, menunggu sesi yang berjalan selesai, lalu keluar dengan rapi (antrean refund tetap di state). File drain sisa dihapus saat start.
- Peringatan saat start kalau versi `flop` CLI berbeda dari yang diuji (`TESTED_CLI`, bawaan 0.12.2).
- Diuji dengan chain/SDK tiruan (offer, drain, `agent_daily_cap`, `transfer_failed`, syarat 0,425, batas 100/24 jam). Belum diuji di chain.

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
