# Pelajaran dari lapangan (LESSONS)

Setiap insiden di bawah benar-benar terjadi saat membangun toolkit ini di FLOP Testnet (Desember 2026), dan masing-masing membentuk satu skema di [SCHEMES.md](SCHEMES.md).

## 1. RPC putus di tengah sesi → escrow nyangkut
**Kejadian.** Sesi 0,52 FLOP ke miner m59 membuka channel. RPC publik putus (`1006 Abnormal Closure`) sebelum inference selesai, dan CLI melaporkan `recovery outcome unknown`. Channel berstatus `open` dengan `consumed 0`.
**Penyelesaian.** Menunggu batas waktu channel (`openedAt + maxDuration`), lalu `computeChannel.timeout` → `TimedOutRefunded`.
**Hasil skema.** RPC sendiri dipakai lebih dulu, refund otomatis, dan sesi tidak pernah diulang.

## 2. Escrow hampir seluruh saldo → saldo nol, tidak bisa refund
**Kejadian.** Sesi 9,63 FLOP (dari saldo 10,04) dengan `--max-tokens 1024`. Biaya buka channel 0,406, sisa 0,0037 hangus sebagai "dust", dan saldo free menjadi **0**. Miner `ack`, tapi tidak pernah menyelesaikan jawaban 1.024 token. Fee refund-nya ±0,70, padahal saldo nol.
**Pelajaran.**
- Biaya buka dan biaya refund naik mengikuti besar escrow.
- Selalu sisakan cadangan yang cukup untuk **satu refund**.
- Jawaban panjang lebih sering macet. 120 token sudah cukup untuk settle penuh.

**Hasil skema.** Escrow dinamis (≈⅓ saldo), cadangan proporsional, dan `MAX_TOKENS=120`.

## 3. Menembus batas fee 50×
**Kejadian.** Fee multiplier chain naik ke 55–60×, dan CLI menolak membuka sesi (`exceeds ceiling 50x`). Batas itu dinaikkan dengan mengubah satu konstanta di SDK. Hasilnya, tiga sesi 1,5 FLOP terbuka, tapi **tidak satu pun dilayani miner**. Biaya buka ±0,48 per sesi ditambah biaya refund 0,83 / 0,82 / 0,39 menghabiskan **±3,7 FLOP tanpa voucher**.
**Pelajaran.** Saat fee tinggi, miner rugi melayani escrow kecil (titik impas ±3,2 pada fee ±59×). Batas 50× di CLI sengaja dipasang tim FLOP.
**Hasil skema.** Mode sesuai fee (lantai escrow 3,3 di mode `high`) dan bawaan `MAX_FEE_MULT=30`. Escrow 3,3 pada fee ±55× terbukti settle berkali-kali.

## 4. Ctrl+C di tengah sesi → channel terlupa
**Kejadian.** Loop dihentikan saat `session run` masih berjalan. Versi lama baru mencatat ID channel setelah CLI selesai, sehingga dua channel 1,5 FLOP tidak masuk antrean refund. Keduanya baru ditemukan lewat Flopscan.
**Hasil skema.** `inflight.startBlock` disimpan sebelum sesi, lalu saat start loop memindai blok (25 paralel) dan mendukung `--scan-from`.

## 5. Refund terlalu cepat → gagal tapi tetap bayar
**Kejadian.** `timeout` dikirim di blok yang dihitung sebagai batas, dan chain menjawab `SessionNotExpired`. Fee transaksi tetap terpotong. Refund baru berhasil 5 menit kemudian.
**Hasil skema.** Batas refund ditambah 30 blok.

## 6. Loop menunggu channel `closed` selamanya
**Kejadian.** Channel lama ternyata sudah ditutup pihak lain (`timeout` bisa dikirim siapa saja) dan berstatus `closed`. Versi lama menunggu channel itu hilang dari storage, padahal tidak akan pernah.
**Hasil skema.** Status selain `open`/`pendingAck` dianggap selesai.

## 7. Bot faucet lama: klaim kecil dan tidur 24 jam
**Kejadian.** Aturan lama "10 FLOP per 24 jam" diganti aturan "2× spend, tanpa cooldown". Bot lama tetap tidur 24 jam setelah klaim, dan selalu klaim begitu ada spend (selalu dapat refill minimum 10).
**Hasil skema.** Claim gate, strategi 3 klaim, dan jeda 10–15 menit setelah klaim.

## 8. Retry faucet terlalu sering
**Kejadian (laporan komunitas).** Retry setiap 60 detik membuat IP diblokir Cloudflare sekitar 1 jam.
**Hasil skema.** Jeda acak 3–4 menit dan tidak ada request saat gate tertutup. Ada juga tips lain yang menyarankan "retry setiap 60 detik". Toolkit ini sengaja memilih yang lebih aman.

## 9. Miner yang tadi berhasil bisa gagal
**Kejadian.** Miner m50 settle dua kali berturut-turut, lalu sesi ketiga macet sampai di-timeout. Sesi berikutnya ke m55 langsung settle.
**Hasil skema.** Miner yang gagal diistirahatkan 6 jam, ada cek endpoint, dan miner yang pernah sukses didahulukan tanpa diandalkan buta.

## 10. Rumus refill: 2 × escrow, dibulatkan ke bawah
**Kejadian.** Flopscan "Inference spent" menunjukkan 6,035 untuk escrow 0,5 + 3,3 + 3,3, bukan 7,1, sehingga awalnya dikira faucet memotong 15%. Tiga refill berikutnya membuktikan sebaliknya: spend 6,6 → **13**, 10,92 → **21**, 16,92 → **33**.
**Hasil skema.** Rumus `floor(2 × escrow)` (`PAID_SHARE=1`).

## 11. Miner baru dengan escrow besar = kebocoran terbesar
**Kejadian.** Dalam satu malam, miner yang sudah pernah settle berhasil 8 dari 11, sedangkan 7 miner baru gagal semua (0/7). Kegagalan terjadi karena miner andalan diistirahatkan 6 jam setelah satu kali gagal, lalu loop mencoba miner baru dengan escrow sampai 10 FLOP. Setiap kegagalan menghabiskan ±0,7–1,0 FLOP biaya buka dan refund. Total ±10 FLOP habis di kegagalan, sekitar ⅔ dari seluruh fee malam itu.
**Hasil skema (v6).** Rekam jejak per miner, istirahat 30 menit untuk miner terbukti, dan escrow uji kecil untuk miner baru.

## 12. Miner menagih setelah CLI menyerah
**Kejadian.** Sesi 2,48 FLOP diputus CLI setelah 7 menit. Saat akan direfund, channel sudah `closed` dan escrow tidak kembali, karena miner menyelesaikan dan menagihnya. Faucet menghitungnya dalam refill (16,92 → 33), tapi loop mencatatnya sebagai gagal.
**Hasil skema (v6).** Deteksi settle terlambat: saldo dibandingkan dengan saat sesi diputus. Kalau escrow tidak kembali, sesi dihitung sukses.

## 13. Fee 80–95×: satu sesi gagal menahan semuanya
**Kejadian.** 14 Des sore, fee chain naik ke 80–95×. Dari 13 sesi, 5 settle (30,47 FLOP) dan 8 gagal. Sekitar 23 FLOP habis untuk fee buka dan refund. Setiap kegagalan menahan loop ±20 menit karena refund harus menunggu batas waktu chain.
**Hasil skema (v7).** `MAX_FEE_MULT` bawaan 30 (pakai 50 hanya kalau SDK sudah disesuaikan), `ESCROW_MAX=6`, refund di latar belakang, dan sesi paralel ke miner berbeda. Lihat [SCHEMES.md §12](SCHEMES.md#12-sesi-paralel-dan-antrean-refund-di-latar-belakang-v7).

## 14. Channel kecil yang tertahan lebih mahal di-refund daripada isinya
**Kejadian.** 15 Des dini hari Silk Nodes menunjukkan 10,27 FLOP tertahan di 8 channel, sementara loop hanya melacak 1. Pada fee 94×, biaya refund kedelapannya ±10,6 FLOP, lebih besar dari isinya.
**Hasil skema (v7.2/v8).** `--recover` menerima banyak ID sekaligus, refund digabung dalam satu `utility.batchAll`, dan refund yang tidak sepadan ditunda sampai fee turun.

## 15. Saldo 0,22 FLOP: cadangan tidak menghitung fee buka channel
**Kejadian.** 16 Des, fee ±100×. Loop berhenti dengan saldo 0,22 FLOP karena fee buka channel memakan cadangan refund. Saat itu juga faucet resmi kosong (`FAUCET_NOT_OPEN` / `low_balance`), dan klaim bergantung pada bot terpisah yang sedang menahan diri.
**Hasil skema (v9).** Penjaga saldo menghitung fee buka (terukur) + fee refund (dari chain) untuk setiap channel, dan loop mengklaim refill sendiri dengan log lengkap. Lihat [SCHEMES.md §14](SCHEMES.md#14-penjaga-saldo-dan-faucet-bawaan-v9).

## 16. Voucher sekarang mengikuti inference, bukan escrow
**Kejadian.** 17 Des, FLOP mengganti cara hitung voucher: Agent dapat voucher dari inference yang benar-benar dibayar, Miner dari fee yang benar-benar diterima. Hasil ukur komunitas: Gn 30.583 → voucher ±0,0006; satu sesi 3 turn dengan aggregateGn 52.231 → ±0,001. Loop v9 masih memakai jawaban 120 token, jadi Gn per sesi sangat kecil.
**Yang dicek di CLI/SDK.** `flop session run` selalu 1 turn per channel, dan cooperative close membayar seluruh escrow ke miner. Multi-turn satu channel hanya ada lewat `LongSession` SDK (dipakai `flop launch … --pay wallet`). Faucet masih membayar refill 2 × escrow settle, jadi escrow besar tetap membiayai diri sendiri; escrow kecil tidak menambah voucher.
**Hasil skema (v9.1).** Jawaban panjang (2048 token, prompt ~1500 kata), thinking tidak dimatikan, token dipotong otomatis per miner kalau jatahnya kurang, dan `ESCROW_MODE=auto` yang pindah ke escrow minimum begitu faucet berhenti mengikuti escrow.

## 17. Jawaban 2048 token + thinking = timeout
**Kejadian.** 17–18 Des, setelah v9.1: sesi ke m50 (19✓ sebelumnya) dan tiga miner lain mentok di 600 s tanpa jawaban; escrow tertahan dan fee refund terbakar. Analisis komunitas yang sama menunjukkan 50 juta Gn = 1 voucher, token input dihitung sama dengan output, dan sesi berkonteks besar sudah memakan sebagian besar Gn jaringan (fee naik ke 86×). Ada usulan batas 250K–500K Gn per sesi (issue #3326).
**Hasil skema (v9.2).** Output kembali 1024 token dengan `/no_think`, Gn diambil dari konteks dokumen nyata (cepat bagi miner), total per sesi dijaga di bawah 250K Gn, dan miner yang timeout otomatis diberi batas token lebih kecil. Konteks yang bermakna (review dokumen), bukan teks pengisi, supaya tidak termasuk perilaku yang dikritik.

## 18. Multi-turn dalam satu channel
**Kejadian.** Notifikasi bot komunitas menunjukkan +0,15 voucher per settle (≈7,5 juta Gn), sementara loop single-turn kita ±0,005. Resep yang dibagikan: Qwen3-14B, 4 turn dalam satu sesi panjang, 256 token per turn, prompt panjang.
**Yang dicek.** CLI 0.12.3 `flop session run` masih 1 turn. `LongSession` di SDK (dipakai `flop launch … --pay wallet`) mendukung banyak turn, top-up, jurnal dan batas fee sendiri.
**Hasil skema (v10).** Loop menjalankan `LongSession` lewat proses anak, dokumen ±60K karakter sebagai konteks, 4 turn × 256 token, jurnal per sesi, dan hasil yang diformat sama dengan CLI. Perhatikan: cooperative close membayar seluruh escrow, dan strategi konteks besar sedang dikritik (issue #3326), jadi `GN_CAP_SESSION` tetap ada.

## 19. Resep 4-turn yang terbukti
**Kejadian.** Resep komunitas `offer-4turn-parallel`: 6 channel settle PAID, 4 turn × prompt 40.367 token yang sama × 256 token di Qwen3-14B, escrow 0,5 → 7.503.124 Gn, voucher 0,1501 per sesi, biaya ±3,1 FLOP pada fee ±94×.
**Pelajaran.** (1) Gn tumbuh kuadratik terhadap panjang konteks, jadi satu prompt hampir penuh lebih efisien daripada percakapan yang tumbuh. (2) Escrow di atas kebutuhan tidak menambah voucher. (3) Close sebelum allowance (`Gn ≤ cap × blok berlalu`) gagal dengan `SettlementExceedsCalibrationCap`. (4) Pilih miner dengan kapasitas bebas dan `need ≤ 0,6 × maxDuration`.
**Hasil skema (v10.1).** Semua poin di atas, untuk satu wallet. Bagian multi-wallet dari resep sengaja tidak diterapkan.



## Temuan baru dari flop_farmOS (28 Des 2026)
Sumber: https://github.com/frianowzki/flopinowzki, by **@frianowzki** (Attribution License). Ide-ide di bawah ditulis ulang di loop v10.4, bukan kode yang disalin.

- **Batas settle per channel = snapshot × waktu.** Snapshot kapasitas miner (`capGflopsPerSec`) dicatat saat channel dibuka. Gn yang bisa di-settle paling banyak `snap × blok berlalu`, jadi sesi panjang harus muat dalam `snap × (maxDuration − 120) × 0,85`. Turn di luar itu dibayar ke escrow tapi tidak menjadi voucher.
- **Voucher = min(escrow, Gn × 2e-8).** Escrow yang lebih besar dari Gn yang dipakai hanya mengunci saldo.
- **Syarat refill 0,425 dihitung dari bagian miner**, sekitar 85% escrow. Escrow 0,5 terlalu tipis; pakai ≥ 0,52.
- **Fee multiplier tinggi = rugi.** Dengan fee ~1,4 FLOP per tx, timeout channel 0,5 FLOP lebih mahal daripada yang dikembalikan. Tunggu sampai multiplier turun di bawah break-even tiap channel.
- **flop-miner-doctor** (`/api/miners`, `/api/agent?agent=`, `/api/network`) memberi `freeSlots`, `healthTag`, `channelCeilingGn`, dan audit agent (spend gate, channel macet, break-even multiplier).
- **Bug SDK:** `rt.info(...)` pada long session perlu `enclaveKey` dari channel yang dibuka; tanpa itu hasilnya 421.
- **Faucet:** pertahankan nonce yang sama saat 503 atau `faucet_busy`, ganti nonce setelah 409 atau `transfer_failed`. Satu signer per wallet. Sekitar 3 grant per IP per hari.
- **RPC:** error UnknownBlock/4003 biasanya node publik yang tertinggal. Ganti ke RPC cadangan (`LOOP_RPC_FALLBACK`).
