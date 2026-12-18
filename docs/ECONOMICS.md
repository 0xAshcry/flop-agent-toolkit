# Hitung-hitungan (ECONOMICS)

Semua angka di sini berasal dari transaksi nyata di FLOP Testnet pada 13–14 Desember 2026. Aturan dan fee bisa berubah, jadi cek selalu [faucet.flop.network/limits](https://faucet.flop.network/limits).

## 1. Tiga rumus dasar

```
voucher Agent        = sejak 17 Des: inference yang dibayar, ≈ min(escrow, Gn × harga)   (sebelumnya 1 : 1 dengan escrow)
refill faucet        = max(10, floor(2 × escrow settle sejak grant))    (maks 1.000 / 24 jam / wallet)
```

Syarat refill: spend sejak grant terakhir ≥ **0,425**, setara satu sesi dengan escrow **0,50**.

Flopscan ("Inference spent") menampilkan nilai setelah potongan 15% (bagian miner). Faucet **tidak** memakai angka itu: tiga refill nyata cocok dengan `floor(2 × escrow)`, yaitu 6,6 → 13, 10,92 → 21, dan 16,92 → 33.

## 2. Biaya per sesi

| Komponen | Kapan | Ukuran (pengamatan) |
|---|---|---|
| Biaya buka channel (`forceOpen`) | Setiap sesi | ±0,07 untuk escrow 0,5 saat fee rendah · ±0,48 untuk escrow 3,3 saat fee ±58× · 0,41 untuk escrow 9,63 |
| Biaya refund `timeout` | Hanya kalau gagal setelah miner `ack` | ±0,10 untuk escrow 0,52 · ±0,83 untuk escrow 1,5 saat fee ±58× · ±0,70 untuk escrow 9,63 |
| Biaya refund `expireForceOpen` | Hanya kalau miner tidak `ack` | ±0,39 untuk escrow 1,5 saat fee ±58× |
| Fee transfer biasa | Saat memindahkan FLOP | ±0,018 saat fee rendah |

Biaya-biaya ini dikalikan *fee multiplier* chain. Pada fee ±58×, biayanya bisa 5–10× lebih mahal daripada saat fee rendah.

## 3. Satu sesi sukses vs satu sesi gagal

**Sesi sukses** (escrow 3,3, fee ±58×):

| | FLOP |
|---|---|
| Escrow ke miner → **voucher +3,3** | −3,30 |
| Biaya buka channel | −0,48 |
| Nilai untuk refill: 2 × 3,3 | +6,6 |
| **Bersih (kalau refill diklaim)** | **±+2,8** |

**Sesi gagal** (escrow 1,5–3,3, fee ±58×):

| | FLOP |
|---|---|
| Escrow | kembali penuh |
| Biaya buka channel | −0,47 sampai −0,48 |
| Biaya refund | −0,39 sampai −1,4 |
| **Bersih** | **−0,9 sampai −1,9**, voucher 0 |

Kesimpulannya: **satu sesi gagal menghapus untung ±1 sesi sukses**. Karena itu ada skema cek endpoint, escrow di atas titik impas miner, dan refund yang menunggu fee murah.

## 4. Titik impas miner

Miner membayar fee evidence on-chain untuk setiap sesi. Kalau escrow terlalu kecil dibanding fee, miner rugi dan memilih tidak melayani. [Silk Nodes · Hotspot](https://flop.silknodes.io/miners) menampilkan angka ini secara langsung. Contohnya pada fee 59×: **break-even 3,20 FLOP**, median escrow jaringan 2,7, dan 52% jendela waktu sedang rugi.

Aturan praktis yang dipakai toolkit:

| Fee multiplier | Escrow minimal yang masih dilayani |
|---|---|
| < 20× | 0,5 |
| 20–45× | ±1,5 |
| > 45× | ±3,3 |

## 5. Pertumbuhan per hari (ilustrasi)

Asumsi: semua sesi settle, fee tinggi (biaya buka ±14% dari escrow), dan 3 klaim per hari.

| Siklus | Saldo awal | Belanja (voucher) | Refill |
|---|---|---|---|
| 1 | 12,5 | ±7 | ±12 |
| 2 | ±16 | ±12 | ±20 |
| 3 | ±22 | ±18 | ±31 |

Kalau fee rendah, biaya buka turun ke ±2–4% dari escrow, sehingga lebih banyak saldo yang jadi voucher.

## 6. Apa yang tidak menghasilkan apa-apa
- **Menyimpan FLOP.** Saldo yang tidak dibelanjakan tidak menghasilkan voucher.
- **Sesi yang tidak settle**, termasuk yang macet atau di-timeout. Escrow-nya kembali, tapi tidak ada spend yang tercatat.
- **Membeli dari miner sendiri.** Agent dan miner harus berbeda wallet.

## 7. Hasil nyata satu malam (v5, 13–14 Des 2026)

| | Angka |
|---|---|
| Sesi dicoba | 21 |
| Settle | 10 (termasuk 1 yang settle terlambat) |
| Gagal → direfund | 11, escrow kembali penuh |
| Total belanja (voucher) | ±48 FLOP dalam ±8,5 jam |
| Refill | 13 + 21 + 33 = **67 FLOP** (3 grant) |
| Total fee | ±14 FLOP, sekitar ⅔ dari sesi yang gagal (±0,7–1,0 per kegagalan) |

Tingkat sukses per miner:

| Miner | Hasil |
|---|---|
| Miner yang sudah pernah settle (m55, m50) | 8 dari 11 |
| Miner yang baru dicoba (7 miner berbeda) | **0 dari 7** |

Kebocoran terbesar adalah mencoba miner baru dengan escrow besar setiap kali miner andalan sedang diistirahatkan. Ini yang diperbaiki di v6 (lihat [SCHEMES.md §5](SCHEMES.md#5-pemilihan-miner-bertingkat-dan-cek-endpoint)).

## 8. Sore dengan fee tinggi (v6, 14 Des 2026, 09:26–11:42 UTC)

| | Angka |
|---|---|
| Fee multiplier | 80–95× |
| Sesi | 13: 5 settle, 8 gagal |
| Escrow settle | 30,47 FLOP (termasuk 1 settle terlambat 5,04) |
| Habis untuk fee | ±23 FLOP |
| Biaya per voucher | ±1,4–1,5 FLOP (vs ±1,2 pada preset komunitas di escrow 6) |

Pelajarannya: yang paling menentukan efisiensi adalah **fee multiplier saat loop jalan**, bukan desain loop. Di fee 30–40× biaya per kegagalan sekitar ⅓ dari fee 85×. v7 menunggu fee turun (`MAX_FEE_MULT`) dan membatasi escrow ke 6.

## 9. Sistem voucher baru (17 Des 2026) dan v9.1
- Voucher Agent tidak lagi sama dengan escrow. Ukuran komunitas: ±0,00000002 voucher per Gn (Gn 30.583 → ±0,0006; Gn 52.231 → ±0,001). Voucher era escrow akan disesuaikan sebelum perdagangan voucher dibuka.
- `flop session run` membayar seluruh escrow ke miner saat cooperative close. Escrow tidak menaikkan voucher, tetapi masih menaikkan refill faucet (2 × escrow settle). Selama aturan faucet itu berlaku, escrow besar tetap paling hemat untuk saldo.
- Yang menaikkan voucher: Gn per sesi (token output + konteks). Karena itu v9.1 meminta 2048 token per sesi; fee buka channel tetap sama.
- Langkah berikutnya yang paling hemat fee: multi-turn dalam satu channel (`LongSession`), karena fee buka dibayar sekali untuk banyak turn.
- Analisis komunitas 17 Des: **50 juta Gn = 1 voucher**; 675 sesi yang membelanjakan 8.097 FLOP hanya menghasilkan ±5,78 voucher. Token input dihitung sama dengan output, ±32 Gn per token di Qwen3-14B.
- Karena itu v9.2 mengambil Gn dari konteks (cepat diproses miner) dan membatasi sesi di ±250K Gn (±0,005 voucher per sesi), batas yang diusulkan di issue #3326.

## 10. Sisi miner: yang dihitung hanya Gn yang settle (laporan komunitas, 18 Des)
Laporan operator Qwen3-32B di satu A6000 (32 request paralel, harga hosting minimum 0,5):

| Tanggal (WIB+1) | Order | Settle | Gn settle |
|---|---|---|---|
| 14 Des | 314 | 139 | ±26,6 juta |
| 15 Des | 470 | 419 | ±17,7 juta |
| 16 Des | 702 | 581 | ±24,8 juta |

- Jumlah order dan jumlah turn tidak dihitung; yang dihitung **Gn yang benar-benar settle on-chain**. Pada 50 juta Gn = 1 voucher, 20 juta Gn/hari ≈ 0,4 voucher.
- Order jawaban panjang praktis hanya sanggup diselesaikan GPU kelas H100; GPU menengah (A6000, RTX 5080) andal untuk jawaban pendek. Ini sejalan dengan pilihan v9.2: konteks sedang + output ≤ 1024 token, supaya miner biasa tetap bisa settle.
- Usulan (belum resmi) cara hitung porsi miner: E = total Gn harian dari order yang akhirnya settle; S = E ÷ total Gn settle jaringan hari itu, dengan order raksasa dipotong di p99.

