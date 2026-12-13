# Hitung-hitungan (ECONOMICS)

Semua angka di sini berasal dari transaksi nyata di FLOP Testnet pada 13–14 Desember 2026. Aturan dan fee bisa berubah, jadi cek selalu [faucet.flop.network/limits](https://faucet.flop.network/limits).

## 1. Tiga rumus dasar

```
voucher Agent        = escrow yang settle ke miner                      (1 : 1)
spend untuk faucet   = escrow × 85%                                      (15% dipotong audit/validator)
refill faucet        = max(10, 2 × spend sejak grant terakhir)           (maks 1.000 / 24 jam / wallet)
```

Syarat refill: spend sejak grant terakhir ≥ **0,425**, setara satu sesi dengan escrow **0,50**.

Contoh di Flopscan ("Inference spent"): sesi 0,5 + 3,3 + 3,3 + 3,3 tercatat **8,84**, yaitu 0,425 + 2,805 × 3.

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
| Nilai untuk refill: 2 × 0,85 × 3,3 | +5,61 |
| **Bersih (kalau refill diklaim)** | **±+1,83** |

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
