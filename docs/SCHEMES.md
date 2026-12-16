# Skema yang diterapkan

Setiap skema di bawah lahir dari masalah nyata saat menjalankan agent di FLOP Testnet. Kronologi lengkapnya ada di [LESSONS.md](LESSONS.md). Untuk tiap skema dijelaskan **masalahnya**, **cara kerjanya**, **angka bawaannya**, dan **cara mengubahnya**.

- [1. Escrow dinamis](#1-escrow-dinamis)
- [2. Mode sesuai fee jaringan](#2-mode-sesuai-fee-jaringan)
- [3. Strategi 3 klaim per 24 jam](#3-strategi-3-klaim-per-24-jam)
- [4. Claim gate](#4-claim-gate)
- [5. Pemilihan miner bertingkat dan cek endpoint](#5-pemilihan-miner-bertingkat-dan-cek-endpoint)
- [6. Refund otomatis dan pemindaian saat restart](#6-refund-otomatis-dan-pemindaian-saat-restart)
- [7. Refund hemat: tunggu fee murah dan +30 blok](#7-refund-hemat-tunggu-fee-murah-dan-30-blok)
- [8. Sesi tidak pernah diulang](#8-sesi-tidak-pernah-diulang)
- [9. Klaim faucet aman-nonce](#9-klaim-faucet-aman-nonce)
- [10. Jeda faucet ramah Cloudflare](#10-jeda-faucet-ramah-cloudflare)
- [11. Satu instance dan batas harian](#11-satu-instance-dan-batas-harian)
- [12. Sesi paralel dan antrean refund di latar belakang (v7)](#12-sesi-paralel-dan-antrean-refund-di-latar-belakang-v7)
- [13. Offer bertanda tangan, tracker settle, refund gabungan (v8)](#13-offer-bertanda-tangan-tracker-settle-refund-gabungan-v8)
- [14. Penjaga saldo dan faucet bawaan (v9)](#14-penjaga-saldo-dan-faucet-bawaan-v9)

---

## 1. Escrow dinamis

**Masalah.** Escrow tetap bermasalah di dua sisi:
- **Terlalu kecil** saat saldo besar: banyak sesi per siklus, dan setiap sesi membayar biaya buka channel sendiri.
- **Terlalu besar** (misalnya seluruh saldo): biaya buka channel dan biaya refund naik mengikuti escrow. Dalam pengujian, escrow 9,63 FLOP kena biaya buka 0,41, dan kalau gagal biaya refund-nya ±0,70. Cadangan 0,4 tidak cukup, sehingga escrow terkunci karena saldo nol.

**Cara kerja.**
```
lantai      = max(ESCROW_MIN, lantai mode fee)          # 0,5 / 1,5 / 3,3
target      = clamp(saldo_free × ESCROW_FRAC, lantai, ESCROW_MAX)
maks_bisa   = min(saldo_free − RESERVE, saldo_free / (1 + %cadangan_mode))
escrow      = min(target, maks_bisa)                    # kalau < lantai → waktunya klaim
cadangan    = max(RESERVE, escrow × %cadangan_mode)
escrow_akhir = max(escrow, minEscrow miner)             # tidak di bawah syarat miner
```

**Contoh** (ESCROW_FRAC 0,33, ESCROW_MAX 10, RESERVE 0,8):

| Saldo | Fee | Mode | Escrow | Cadangan |
|---|---|---|---|---|
| 5,2 | 58× | high | 3,30 | 1,32 |
| 12,5 | 58× | high | 4,14 | 1,66 |
| 12,5 | 10× | low | 4,14 | 0,80 |
| 30 | 58× | high | 9,90 | 3,96 |
| 60 | 15× | low | 10,00 (batas) | 1,50 |
| 4,0 | 58× | high | tidak cukup → **klaim** | |

**Setelan:** `ESCROW_FRAC`, `ESCROW_MIN`, `ESCROW_MAX`, `RESERVE`.

---

## 2. Mode sesuai fee jaringan

**Masalah.** Semua fee transaksi di FLOP dikalikan *fee multiplier* chain (`transactionPayment.nextFeeMultiplier`). Angkanya naik saat blok penuh. Dalam pengujian, multiplier bergerak dari normal sampai ±60×, dan runtime membatasinya maksimal 100×. Akibatnya:
- Biaya buka channel untuk escrow 0,5 bisa ±0,07 (fee rendah) atau ±0,49 untuk escrow 1,5 (fee ±58×).
- Miner juga membayar fee evidence. Saat fee tinggi, sesi kecil membuat miner rugi, jadi **miner tidak mau melayani escrow kecil**. Silk Nodes mencatat titik impas escrow ±3,20 FLOP pada fee ±59×. Tiga sesi 1,5 FLOP pada fee itu semuanya tidak dilayani.
- CLI resmi menolak membuka sesi di atas **50×** (batas bawaan di SDK).

**Cara kerja.** Setiap putaran membaca multiplier lalu memilih mode:

| Mode | Fee multiplier | Escrow minimal | Cadangan |
|---|---|---|---|
| `high` | > `HIGH_FEE` (45) | `FLOOR_HIGH` (3,3) | 40% escrow |
| `mid` | `LOW_FEE`–`HIGH_FEE` (20–45) | `FLOOR_MID` (1,5) | 20% escrow |
| `low` | < `LOW_FEE` (20) | `ESCROW_MIN` (0,5) | 15% escrow |
| tunggu | > `MAX_FEE_MULT` (30) | tidak ada sesi | |

Bawaannya `MAX_FEE_MULT=30`, artinya mode `high` tidak dipakai sampai kamu menaikkan batas itu. Ini pilihan yang paling hemat. Kalau mau tetap jalan saat fee tinggi, set `MAX_FEE_MULT` sampai 49 (di bawah batas CLI 50). Mode `high` lalu otomatis memakai escrow di atas titik impas miner.

**Setelan:** `MAX_FEE_MULT`, `HIGH_FEE`, `LOW_FEE`, `FLOOR_HIGH`, `FLOOR_MID`, `FEE_WAIT_S`.

---

## 3. Strategi 3 klaim per 24 jam

**Masalah.** Aturan faucet saat ini (dari [faucet.flop.network/limits](https://faucet.flop.network/limits)):
- refill = **2× spend yang settle sejak grant terakhir**, minimal **10 FLOP**, maksimal 1.000 per wallet per 24 jam,
- syarat minimal spend **0,425 FLOP**, setara escrow 0,5 setelah potongan 15%,
- tidak ada cooldown alamat setelah spend yang memenuhi syarat,
- tapi per klien hanya **±3 grant per IP per hari**.

Karena jumlah grant terbatas, nilai setiap klaim harus dimaksimalkan.

**Cara kerja.** Loop meminta klaim (lewat `claim-now`, lihat skema 4) dalam salah satu kondisi:

| Pemicu | Kondisi | Alasan |
|---|---|---|
| **Klaim bonus** | Belum ada refill dalam 24 jam, spend sejak refill ≥ 0,5, `floor(2 × spend) < 10`, dan saldo < `EARLY_CLAIM_BELOW` (15) | Minimal 10 FLOP lebih besar dari 2× spend. Modal kecil cepat bertambah. |
| **Klaim besar** | Saldo tidak cukup untuk satu sesi lagi | Seluruh spend sejak refill terakhir dikonversi jadi refill 2× dalam satu grant. |
| `STOP_PCT` (opsional) | Saldo ≤ X% dari saldo tertinggi | Untuk yang lebih suka berhenti di persentase tertentu. Bawaannya mati. |

Kalau jatah `MAX_CLAIMS_24H` sudah terpakai, loop **tidak** meminta klaim. Loop mengirim notifikasi jam klaim berikutnya bisa dilakukan, lalu menunggu.

Refill yang masuk dicatat waktunya di `loop-state.json`. Spend sejak refill direset ke 0.

**Setelan:** `MAX_CLAIMS_24H`, `EARLY_CLAIM_BELOW`, `PAID_SHARE` (1), `STOP_PCT`.

---

## 4. Claim gate

**Masalah.** Kalau bot faucet berjalan sendiri, ia langsung klaim begitu ada spend 0,5. Hasilnya selalu refill minimum 10, dan jatah 3 grant per hari habis untuk refill kecil. Bot juga terus mengirim request ke faucet, yang menambah risiko kena rate limit.

**Cara kerja.** Dua file di folder agent:

| File | Kapan ada | Efek ke bot faucet |
|---|---|---|
| `claim-gate` (berisi PID loop) | Selama `flop-loop.mjs` berjalan | Bot **diam** dan tidak mengirim request sama sekali |
| `claim-now` | Saat loop meminta refill | Bot mengirim klaim. Kalau berhasil, file dihapus. |

Pengaman tambahan:
- Kalau loop mati tanpa sempat membersihkan (crash, `kill -9`), bot mendeteksi bahwa PID di `claim-gate` sudah tidak hidup. Bot lalu menghapus kedua file dan kembali ke mode biasa.
- Kalau bot sedang menunggu hasil klaim yang belum pasti (nonce tertunda), bot tetap menyelesaikannya walaupun gate tertutup.

---

## 5. Pemilihan miner bertingkat dan cek endpoint

**Masalah.** Escrow yang terkunci di miner yang mati, penuh, atau lambat menghabiskan biaya buka plus biaya refund (±0,7–1,0 FLOP per kegagalan). Data satu malam (v5): miner yang sudah pernah settle berhasil **8 dari 11**, sedangkan miner yang baru dicoba **0 dari 7**. Kebocoran utamanya: begitu miner andalan gagal sekali, miner itu diistirahatkan 6 jam, lalu loop pindah ke miner baru dengan escrow besar (sampai 10 FLOP).

**Cara kerja (v6).**
1. **Sumber:** feed offer [FLOPMesh](https://flopmesh.com/api/session-offers), ditambah `PREFER_MINERS` (format `ss58@endpoint@model`).
2. **Saring:** `routable`, `capacity_fits`, `capacity_free_slots > 0`, dan bukan miner sendiri (`OWN_MINERS`).
3. **Catatan rekam jejak per miner** (`loop-state.json` → `stats`): jumlah sukses, jumlah gagal, waktu gagal terakhir.
   - Tingkat sukses = `(ok + 1) / (ok + gagal + 2)`. Diberi nilai awal supaya satu hasil tidak terlalu menentukan.
   - **Terbukti** = minimal `PROVEN_MIN_OK` (2) settle dan tingkat sukses ≥ `PROVEN_MIN_RATE` (0,6).
4. **Masa istirahat setelah gagal:**

   | Miner | Istirahat |
   |---|---|
   | Terbukti | `PROVEN_COOLDOWN_MIN` (30 menit) |
   | Belum terbukti | `FAIL_COOLDOWN_H` (6 jam) |
   | Endpoint tidak merespons | ±1 jam |

5. **Escrow uji (probe):** miner yang belum terbukti hanya diberi **escrow lantai mode fee** (0,5 / 1,5 / 3,3) atau `PROBE_ESCROW`. Escrow besar hanya untuk miner terbukti. Jadi miner baru diuji dengan risiko kecil, dan kalau settle, tetap jadi voucher.
6. **Urutan:**
   1. miner terbukti, yang tingkat suksesnya paling tinggi lebih dulu,
   2. miner yang belum pernah gagal sebelum miner yang pernah gagal,
   3. urutan model `MODEL_RANK` (v7: 14b → 8b → 4b → 32b-fp8; model lain dilewati),
   4. ada di feed dan antrean paling kosong,
   5. urutan `PREFER_MINERS`,
   6. escrow paling kecil.
7. **Cek endpoint** sebelum escrow dikunci: `GET` dengan batas 6 detik. Balasan HTTP apa pun dihitung "hidup".
8. **Settle terlambat:** kalau CLI menyerah tapi miner tetap menutup channel dan menagih escrow (escrow tidak kembali), loop menghitungnya sebagai **sukses** (`LATE SETTLED ✅`). Spend, voucher, dan rekam jejak miner ikut diperbarui. Ini terjadi nyata: channel 2,48 FLOP dibayar setelah CLI berhenti, dan faucet menghitungnya dalam refill.

Lihat rekam jejak miner kapan saja dengan `node bin/flop-loop.mjs --stats`.

**Settle terlambat di v7** tidak lagi ditebak dari saldo (dengan sesi paralel, saldo berubah karena sesi lain). Loop membaca event channel itu di chain: `TimedOutRefunded`/`ForceOpenExpired` berarti escrow kembali, event settle/close berarti miner menagih (`LATE SETTLED ✅`).

**Setelan:** `OFFERS_URL`, `PREFER_MINERS`, `OWN_MINERS`, `FAIL_COOLDOWN_H`, `PROVEN_COOLDOWN_MIN`, `PROVEN_MIN_OK`, `PROVEN_MIN_RATE`, `PROBE_ESCROW`, `MODEL_RANK`.

---

## 6. Refund otomatis dan pemindaian saat restart

**Masalah.** Sesi bisa gagal karena miner tidak `ack`, miner macet, atau RPC putus. Escrow aman, tapi harus ditarik kembali secara aktif. Ada juga kasus nyata: loop dihentikan dengan Ctrl+C di tengah sesi, sehingga versi lama tidak tahu ID channel-nya dan escrow terlupa.

**Cara kerja.**
- Setelah sesi tidak settle, ID channel diambil dari output CLI. Kalau tidak ada, loop **memindai blok sejak sesi dimulai** dan mencari event `ForceOpenRequested`/`ChannelOpened` milik wallet ini.
- Sebelum `session run`, loop menyimpan `inflight = { startBlock }` ke `loop-state.json`. Kalau loop mati di tengah sesi, saat start berikutnya loop memindai dari blok itu (25 blok paralel) dan memasukkan channel yang masih terbuka ke antrean refund.
- Antrean refund disimpan di file, jadi tetap ada walaupun loop di-restart. Sampai v6 antrean diproses **sebelum** sesi baru; sejak v7 diproses **di latar belakang** (lihat §12).
- `open` direfund dengan `computeChannel.timeout`, sedangkan `pendingAck` direfund dengan `computeChannel.expireForceOpen`. Yang kedua lebih murah.

**Opsi:** `--scan-from <blok>`, `--recover 0x<channelId>`.

---

## 7. Refund hemat: tunggu fee murah dan +30 blok

**Masalah.**
- Biaya refund ikut fee multiplier. Pada fee ±58×, refund channel 1,5 FLOP kena ±0,83 FLOP. Padahal escrow yang lewat batas waktu **sudah aman**, karena miner tidak bisa lagi mengklaimnya.
- Refund yang dikirim tepat di batas waktu ditolak chain (`SessionNotExpired`), tapi **fee-nya tetap terpotong**.

**Cara kerja.**
- Refund ditunda selama fee multiplier > `MAX_FEE_MULT`.
- Batas refund untuk `open` = `openedAt + maxDuration + 30 blok`.
- Sebelum mengirim, saldo dicek. Kalau tidak cukup untuk fee refund, kamu dapat notifikasi berisi jumlah yang perlu diisi ke wallet agent.

---

## 8. Sesi tidak pernah diulang

**Masalah.** "Coba lagi" pada sesi yang gagal berarti membuka channel **baru** dengan escrow baru, sementara escrow lama masih terkunci. Saldo cepat habis.

**Cara kerja.** Satu sesi = satu `flop session run`. Apa pun hasilnya, channel yang masih terbuka masuk antrean refund, dan miner itu diistirahatkan. Sesi berikutnya baru dibuka setelah antrean refund kosong.

Pengecualian: kalau CLI menolak **sebelum** membuka channel karena fee multiplier di atas batas CLI, tidak ada yang terkunci. Percobaan itu tidak dihitung dan miner tidak disalahkan.

---

## 9. Klaim faucet aman-nonce

**Masalah.** Request klaim bisa timeout padahal sudah diproses faucet. Kalau langsung dikirim ulang dengan nonce baru, risikonya klaim ganda atau ditolak.

**Cara kerja** (`flop-faucet-loop.zsh`):
- **Hasil belum pasti** (`FAUCET_OUTCOME_UNKNOWN` atau timeout): nonce disimpan, lalu bot mencoba lagi dengan **nonce yang sama**. Faucet mencocokkannya dengan klaim lama.
- **"Not forwarded"** (503 antrean penuh): request tidak pernah sampai, jadi nonce baru aman.
- Error setup (password atau keystore): bot berhenti dan menulis pesan yang jelas.

**Penting:** nonce tertunda hanya disimpan di memori bot. Jangan memasang ulang bot saat baris terakhir log-nya `unknown outcome`.

---

## 10. Jeda faucet ramah Cloudflare

**Masalah.** Faucet berada di belakang Cloudflare. Laporan komunitas: retry setiap ±60 detik membuat IP diblokir sekitar 1 jam, sehingga klaim justru jadi lebih lama.

**Cara kerja.**

| Kondisi | Jeda |
|---|---|
| Antrean penuh / bisa dicoba lagi | acak 180–240 detik (atau `retry_after` kalau lebih lama, maksimal 30 menit) |
| Error sementara (timeout, RPC) | 3 → 6 → 12 … maksimal 30 menit, plus jitter |
| Belum ada spend baru | 20–25 menit |
| Setelah klaim berhasil | 10–15 menit (tidak ada cooldown 24 jam lagi) |
| Slot berikutnya diketahui (`next_free_at`) | tidur sampai saat itu + 20–80 detik acak, tanpa berebut |
| Loop sedang belanja (gate) | **tidak ada request sama sekali** |

---

## 11. Satu instance dan batas harian

- `loop.lock` berisi PID. Kalau loop kedua dijalankan selagi yang pertama masih hidup, loop kedua menolak start. Dua loop pada satu wallet akan saling tabrak nonce dan saldo.
- `MAX_SESSIONS_PER_DAY` (60 sejak v7) menjadi rem darurat kalau ada perilaku tak terduga.
- Notifikasi muncul di macOS (`osascript`) dan, kalau diisi, di Discord (`DISCORD_WEBHOOK`) untuk kejadian penting: pause, refill masuk, dan refund yang butuh saldo.

---

## 12. Sesi paralel dan antrean refund di latar belakang (v7)

**Masalah.** Di v6 semuanya berurutan. Satu sesi gagal menahan loop sekitar 20 menit: 7 menit sampai CLI menyerah, lalu 10–12 menit menunggu batas refund dari chain (`pendingAck` + `ackWindow`). Pada 14 Des sore (fee 80–95×), 8 dari 13 sesi gagal, sehingga sebagian besar waktu habis untuk menunggu. Hanya satu model (qwen3-14b) yang dipakai, jadi pilihan miner sedikit.

**Cara kerja.**
1. **Penjadwal** memulai sampai `PARALLEL` sesi sekaligus, minimal `STAGGER_S` detik terpisah, dan **setiap sesi ke miner berbeda** (sharding).
2. **Gagal tidak lagi menahan slot.** Channel yang gagal masuk antrean, dan slot langsung dipakai untuk sesi berikutnya.
3. **Refunder di latar belakang** memeriksa antrean setiap `REFUND_POLL_S` detik dan me-refund channel yang batas waktunya sudah lewat, tetap dengan aturan fee murah dan +30 blok (§7).
4. **Transaksi wallet diantrekan.** Pembukaan channel (selama `OPEN_HOLD_S` pertama sebuah sesi) dan refund tidak pernah ditandatangani bersamaan, jadi nonce akun tidak bertabrakan.
5. **Cadangan per sesi.** Setiap sesi yang jalan menahan cadangan refund-nya sendiri, jadi saldo selalu cukup untuk me-refund semua channel yang mungkin gagal.
6. **Model otomatis.** `MODEL_RANK` menentukan model yang dipakai dan urutannya (bawaan 14b → 8b → 4b → 32b-fp8), mengikuti preset komunitas.
7. **Restart.** Semua sesi yang sedang jalan dicatat (`inflight` berupa daftar). Kalau loop dihentikan, start berikutnya memindai blok sejak sesi tertua dan memasukkan channel yang masih terbuka ke antrean.
8. **Klaim.** Loop hanya meminta refill saat tidak ada sesi yang jalan. Antrean refund yang masih menunggu fee murah tidak menahan klaim: escrow yang kembali saat menunggu refill dicatat terpisah, jadi tidak dikira refill.

**Setelan:** `PARALLEL`, `STAGGER_S`, `OPEN_HOLD_S`, `REFUND_POLL_S`, `SESSION_TIMEOUT`, `MODEL_RANK`, `ESCROW_MAX`.

---

## 13. Offer bertanda tangan, tracker settle, refund gabungan (v8)

Diadaptasi dari [khenzarr/flop-agent](https://github.com/khenzarr/flop-agent) dan tracker publik [flop.trackingport.com](https://flop.trackingport.com/api/miners).

**Masalah.** Sebagian besar kegagalan v6/v7 adalah `pendingAck`: dengan `--via force`, escrow dikunci dulu dan miner harus `ack`. Kalau miner sibuk atau tidak mau, channel tertahan sampai `ackWindow` lewat. Selain itu, pilihan miner hanya dari feed FLOPMesh tanpa data apakah miner itu benar-benar sedang settle. Refund juga dikirim satu per satu, sehingga 8 channel kecil yang tertahan butuh fee lebih besar dari isinya.

**Cara kerja.**
1. **`--via auto` + indexer resmi.** CLI mencari offer yang sudah ditandatangani miner (`mailbox.testnet.flop.network`). Channel dari offer itu sudah disetujui miner, jadi tidak ada tahap `pendingAck`. Kalau tidak ada offer yang cocok, CLI jatuh ke `force` seperti sebelumnya.
2. **Tracker settle.** Setiap 5 menit loop membaca statistik publik: jumlah settle 1 jam terakhir dan tingkat sukses 24 jam per miner.
   - Urutan pilihan: miner yang terbukti untukmu → miner yang di tracker sedang settle dengan sukses ≥ `TRACK_MIN_RATE` → urutan model.
   - Miner yang belum terbukti untukmu dan di tracker suksesnya di bawah `TRACK_BAD_RATE` dilewati.
   - Miner aktif di tracker yang punya endpoint juga ikut jadi kandidat walau tidak ada di FLOPMesh.
3. **Model 8b didahulukan.** Di tracker, miner 8b dan 4b settle ratusan kali per jam; antreannya lebih lancar daripada 14b.
4. **Refund gabungan.** Semua channel yang sudah boleh direfund dikirim dalam satu `utility.batchAll` (maks. `REFUND_BATCH`), jadi biaya dasar transaksi dibayar sekali. Channel yang isinya lebih kecil dari ±1,25× bagian fee-nya ditunda. Kalau batch gagal (atomik, gagal semua), loop beralih ke satu per satu selama 30 menit.
5. **Channel `Settling` difinalisasi.** Kalau miner sudah memulai penutupan, setelah `challengeEnd` loop memanggil `computeChannel.finalize` dan menghitungnya sebagai settle.
6. **`/no_think`** pada prompt Qwen: jawaban lebih pendek dan cepat.
7. **RPC cadangan PublicNode** dengan cek genesis.

**Yang sengaja tidak diambil.** Referensi memakai escrow sekecil mungkin (110% dari minimum offer). Di sini refill faucet = 2× escrow yang settle, dan data menunjukkan escrow 6 lebih murah per voucher daripada 2, jadi escrow dinamis (maks. 6) tetap dipakai.

**Setelan:** `SESSION_VIA`, `FLOP_INDEXER_URL`, `TRACKER_URL`, `TRACK_MIN_RATE`, `TRACK_BAD_RATE`, `MODEL_RANK`, `REFUND_BATCH`, `NO_THINK`, `LOOP_RPC_FALLBACK`.

---

## 14. Penjaga saldo dan faucet bawaan (v9)

**Masalah.** 16 Des, di fee ±100×, loop berhenti dengan saldo **0,22 FLOP**. Cadangan lama (`RESERVE` / persentase escrow) tidak memperhitungkan **fee buka channel**, yang di fee setinggi itu bisa lebih dari 1 FLOP. Kalau sesi terakhir gagal, tidak ada saldo untuk me-refund escrow-nya. Selain itu, klaim refill bergantung pada bot terpisah: loop hanya menulis `claim-now`, dan kalau bot tertahan atau mati, tidak ada yang mengklaim.

**Penjaga saldo.**
1. Fee refund dibaca langsung dari chain (`paymentInfo` transaksi `timeout`) pada multiplier saat ini.
2. Fee buka channel diukur dari sesi sebelumnya: saldo sebelum − saldo sesudah − escrow. Nilainya diskalakan ke multiplier saat ini. Sebelum ada pengukuran, dipakai perkiraan aman (3× fee refund).
3. Sesi baru hanya dimulai kalau `saldo ≥ escrow + fee buka + cadangan × (sesi jalan + antrean refund + 1)`, dengan cadangan = `max(RESERVE, REFUND_KEEP_X × fee refund)`.

Hasilnya, setiap channel yang mungkin gagal selalu punya dana untuk direfund.

**Faucet bawaan (`FAUCET=builtin`).**
1. Begitu saldo tidak cukup untuk satu sesi yang aman, loop pause dan jalur faucet di dalam loop mulai bekerja.
2. Kalau 3 refill sudah dipakai dalam 24 jam, jalur faucet menunggu jendela berikutnya dan mencatat jamnya di log.
3. Satu nonce dipakai sampai ada jawaban final, dan disimpan di file status, jadi tetap sama walaupun loop di-restart.
4. Jawaban faucet ditangani begini:
   - sibuk / "not forwarded": coba lagi 3–4 menit kemudian dengan nonce yang sama;
   - faucet kosong (`FAUCET_NOT_OPEN`, `low_balance`): cek lagi tiap ±15 menit;
   - dibatasi (429 / limit): tunggu sesuai `retry after`, minimal 30 menit;
   - hasil tidak pasti: cek ulang dengan nonce yang sama setelah ±31 menit;
   - berhasil: tunggu saldo naik. Begitu refill masuk, loop langsung lanjut belanja.
5. Semua langkah tercatat di `~/flop-loop.log` dengan awalan `faucet:`.

**Pindah dari bot lama.** Hentikan bot `launchd` supaya hanya satu proses yang mengklaim (perintahnya muncul di log saat loop start). Untuk tetap memakai bot, jalankan loop dengan `FAUCET=bot`.

**Setelan:** `FAUCET`, `FAUCET_BUSY_S`, `FAUCET_EMPTY_S`, `FAUCET_UNKNOWN_S`, `REFUND_KEEP_X`, `RESERVE`.
