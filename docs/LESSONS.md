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

## 10. Spend dihitung setelah potongan 15%
**Kejadian.** Flopscan "Inference spent" menunjukkan 6,035 untuk escrow 0,5 + 3,3 + 3,3, bukan 7,1.
**Hasil skema.** `PAID_SHARE=0,85` dipakai dalam perkiraan refill dan keputusan klaim bonus.
