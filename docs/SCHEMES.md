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
| **Klaim bonus** | Belum ada refill dalam 24 jam, spend sejak refill ≥ 0,5, `2 × 85% × spend < 10`, dan saldo < `EARLY_CLAIM_BELOW` (15) | Minimal 10 FLOP lebih besar dari 2× spend. Modal kecil cepat bertambah. |
| **Klaim besar** | Saldo tidak cukup untuk satu sesi lagi | Seluruh spend sejak refill terakhir dikonversi jadi refill 2× dalam satu grant. |
| `STOP_PCT` (opsional) | Saldo ≤ X% dari saldo tertinggi | Untuk yang lebih suka berhenti di persentase tertentu. Bawaannya mati. |

Kalau jatah `MAX_CLAIMS_24H` sudah terpakai, loop **tidak** meminta klaim. Loop mengirim notifikasi jam klaim berikutnya bisa dilakukan, lalu menunggu.

Refill yang masuk dicatat waktunya di `loop-state.json`. Spend sejak refill direset ke 0.

**Setelan:** `MAX_CLAIMS_24H`, `EARLY_CLAIM_BELOW`, `PAID_SHARE` (0,85), `STOP_PCT`.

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

**Masalah.** Escrow yang terkunci di miner yang mati atau penuh menghabiskan biaya buka plus biaya refund. Miner juga bisa naik-turun: miner yang tadi berhasil bisa gagal di sesi berikutnya.

**Cara kerja.**
1. **Sumber:** feed offer [FLOPMesh](https://flopmesh.com/api/session-offers), ditambah `PREFER_MINERS` (format `ss58@endpoint@model`).
2. **Saring:** `routable`, `capacity_fits`, `capacity_free_slots > 0` (antrean tidak penuh). Miner milik sendiri (`OWN_MINERS`) dan miner yang gagal dalam `FAIL_COOLDOWN_H` jam terakhir dibuang, begitu juga yang escrow minimalnya melebihi kemampuan saldo.
3. **Urutkan:**
   1. miner yang **pernah settle** untuk wallet ini,
   2. **model lebih besar** (`qwen3-32b` > `14b` > `8b`, bisa dimatikan dengan `BIG_MODEL_FIRST=0`),
   3. ada di feed (status siap diketahui) dan **antrean paling kosong**,
   4. urutan di `PREFER_MINERS`,
   5. escrow minimal paling kecil.
4. **Cek endpoint:** sebelum escrow dikunci, kirim satu `GET` ke endpoint miner dengan batas 6 detik. Balasan HTTP apa pun dihitung "hidup". Kalau timeout, DNS gagal, atau koneksi ditolak, miner dilewati dan dicoba lagi sekitar 1 jam kemudian.

**Setelan:** `OFFERS_URL`, `PREFER_MINERS`, `OWN_MINERS`, `FAIL_COOLDOWN_H`, `BIG_MODEL_FIRST`.

---

## 6. Refund otomatis dan pemindaian saat restart

**Masalah.** Sesi bisa gagal karena miner tidak `ack`, miner macet, atau RPC putus. Escrow aman, tapi harus ditarik kembali secara aktif. Ada juga kasus nyata: loop dihentikan dengan Ctrl+C di tengah sesi, sehingga versi lama tidak tahu ID channel-nya dan escrow terlupa.

**Cara kerja.**
- Setelah sesi tidak settle, ID channel diambil dari output CLI. Kalau tidak ada, loop **memindai blok sejak sesi dimulai** dan mencari event `ForceOpenRequested`/`ChannelOpened` milik wallet ini.
- Sebelum `session run`, loop menyimpan `inflight = { startBlock }` ke `loop-state.json`. Kalau loop mati di tengah sesi, saat start berikutnya loop memindai dari blok itu (25 blok paralel) dan memasukkan channel yang masih terbuka ke antrean refund.
- Antrean refund selalu diproses **sebelum** sesi baru. Statusnya disimpan di file, jadi tetap ada walaupun loop di-restart.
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
- `MAX_SESSIONS_PER_DAY` (20) menjadi rem darurat kalau ada perilaku tak terduga.
- Notifikasi muncul di macOS (`osascript`) dan, kalau diisi, di Discord (`DISCORD_WEBHOOK`) untuk kejadian penting: pause, refill masuk, dan refund yang butuh saldo.
