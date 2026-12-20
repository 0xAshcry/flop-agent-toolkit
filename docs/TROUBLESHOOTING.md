# Arti log dan mengatasi masalah (TROUBLESHOOTING)

## Log `flop-loop.mjs` (`~/flop-loop.log`)

| Baris | Artinya | Tindakan |
|---|---|---|
| `start — wallet …` | Loop mulai | – |
| `plan: fees 55.0x (high), free 8.78, escrow 3.3 …` | Keputusan escrow untuk sesi berikutnya | – |
| `session #N today → https://mXX…` | Sesi dimulai. **Jangan Ctrl+C sekarang.** | Tunggu 1–7 menit |
| `SETTLED ✅ 3.3 FLOP to … [4✓/1✗ proven]` | Miner dibayar, voucher masuk. Di dalam kurung: rekam jejak miner. | Aman untuk Ctrl+C dalam 90 detik |
| `LATE SETTLED ✅ …` | CLI sempat menyerah, tapi miner tetap menagih. Dihitung sukses. | – |
| `… escrow 1.5 (probe) …` | Miner belum terbukti, jadi diuji dengan escrow kecil | – |
| `session CLI took too long — stopping it` | Miner lambat atau macet | Otomatis: refund lalu ganti miner |
| `session not settled (…)` | Sesi gagal | Otomatis: channel masuk antrean refund |
| `channel 0x… can be refunded, but fee multiplier is X > Y — waiting` | Escrow aman, menunggu fee murah | – |
| `refund timeout finalized … TimedOutRefunded` | Escrow kembali | – |
| `refund expireForceOpen finalized … ForceOpenExpired` | Escrow kembali (miner tidak pernah `ack`) | – |
| `refund failed: … SessionNotExpired` | Refund terlalu cepat (versi lama) | Perbarui ke versi terbaru |
| `chain fee multiplier X > Y — re-checking every Ns` | Fee terlalu mahal | Tunggu, atau naikkan `MAX_FEE_MULT` (≤ 49) |
| `NOTIFY Balance … Paused, asking the faucet bot …` | Saldo habis, minta refill | Cek log bot faucet |
| `NOTIFY Refill arrived: +X → Y FLOP …` | Refill masuk, loop lanjut | – |
| `… refills were already claimed in 24h. Next claim from HH:MM UTC` | Jatah klaim habis | Tunggu |
| `skip https://mXX…: endpoint not answering` | Miner mati | Otomatis dilewati |
| `no ready miner for escrow …` | Tidak ada offer yang cocok | Otomatis dicoba lagi 5 menit |
| `found still-open channel 0x… — will refund it` | Channel tertinggal ditemukan saat start | – |
| `another flop-loop is running (pid N)` | Loop kedua ditolak | Hentikan yang pertama, atau hapus `loop.lock` kalau PID itu sudah tidak ada |

## Log bot faucet (`~/flop-faucet.log`)

| Baris | Artinya | Tindakan |
|---|---|---|
| `flop-loop is spending — holding claims …` | Gate tertutup, bot diam | – |
| `CLAIMED ✅ …` | Refill dikirim | – |
| `wait [FAUCET_REFUSED] … Claim capacity full … not forwarded` | Antrean faucet penuh | Otomatis, jeda 3–4 menit |
| `unknown outcome … will reconcile with the same nonce` | Hasil belum pasti | **Jangan pasang ulang bot.** Otomatis dicek ulang. |
| `needs spend … waiting for a settled session` | Belum ada spend baru sejak grant | Jalankan atau biarkan loop belanja |
| `wallet cap …` | Batas per wallet tercapai | Otomatis menunggu |
| `claim-gate left by a stopped flop-loop — removing it` | Loop mati tanpa sempat membersihkan | Otomatis |
| `STOP … — fix this` | Password/keystore/argumen salah | Perbaiki `flop.env` atau keystore |

## Masalah umum

### Sesi gagal / CLI berhenti dengan `SESSION_FAILED`
Simpan channel ID dari log, jangan membeli sesi baru dulu, lalu cek status channel:
```bash
flop --network testnet channel list --agent <alamat-agent> --include-closed --json
```
Channel yang masih terbuka bisa dimasukkan ke antrean refund loop: `node bin/flop-loop.mjs --recover 0x<id>`. Settle paksa (`"cooperative": false`) diselesaikan dengan `flop channel finalize <id>` setelah jendela challenge.

### Faucet: `agent_daily_cap`, `transfer_failed`, "finish a paid session first"
- `agent_daily_cap`: batas 100 FLOP per 24 jam untuk wallet ini. Loop menunggu sendiri.
- `transfer_failed`: final, tidak ada yang dibayar. Loop membuat klaim baru dengan nonce baru.
- "a refill needs ≥ 0.425": grant terakhir belum dibelanjakan ke miner independen. Loop menunggu sampai ada sesi yang settle.

### Menghentikan loop dengan rapi
`touch ~/.flop-agent/loop.drain`: loop tidak membuka sesi baru, menunggu sesi yang berjalan selesai, lalu keluar.

**Saldo free 0 tapi ada escrow terkunci.**
Cek dulu di Flopscan bagian "Compute Channels", atau pakai `node bin/flop-channel.mjs 0x<id> <alamat>`. Kalau statusnya `open` atau `pendingAck` dan sudah lewat batas waktu, isi sedikit FLOP ke wallet agent untuk membayar fee refund, lalu jalankan `node bin/flop-timeout.mjs 0x<id>`, atau biarkan loop yang mengurus.

**Sesi selalu gagal.**
- Cek fee multiplier. Kalau > 45×, escrow di bawah ±3,2 jarang dilayani miner.
- Ganti RPC ke node sendiri (`LOOP_RPC`).
- Jalankan `--reset-fails` kalau semua miner sudah terlanjur diistirahatkan.

**Refill tidak datang.**
- `tail -n 5 ~/flop-faucet.log`
- Pastikan ada sesi yang settle **setelah** grant terakhir. Spend yang dihitung minimal 0,425 (escrow 0,5).
- Batasnya 3 grant per IP per hari. Klaim keempat menunggu jendela 24 jam.

**ID channel terpotong di terminal.**
Jangan menyalin alamat atau ID dari output yang kolomnya menempel. Pakai `jq` atau `flop-findchan.mjs` supaya nilainya lengkap. Alamat SS58 = 48 karakter, ID channel = 66 karakter.
