# FLOP Agent Toolkit

[Bahasa Indonesia](README.md) | [English](README.en.md)

Agent otomatis untuk **FLOP Network Testnet**. Toolkit ini menjalankan siklus lengkap seorang agent, terus-menerus dan aman:

```
belanja inference ke miner  →  payment settle  →  Agent Voucher (1:1)  →  klaim refill faucet 2×  →  ulangi
```

Semua langkah berjalan sendiri: memilih miner yang siap, membuka sesi, me-refund escrow yang nyangkut, menunggu saat fee jaringan terlalu mahal, dan meminta refill faucet pada saat yang paling menguntungkan.

> **Bukan proyek resmi FLOP Labs.** Ini toolkit komunitas, hanya untuk testnet. Test FLOP tidak punya nilai uang. Aturan faucet dan voucher bisa berubah sewaktu-waktu. Cek selalu [faucet.flop.network/limits](https://faucet.flop.network/limits) dan pengumuman resmi [@flop_labs](https://x.com/flop_labs).
> **Kunci tetap di komputermu.** Script hanya membaca keystore lokal, dan password diberikan ke CLI resmi lewat variabel environment (`--password-env`). Tidak ada seed, keystore, atau password yang dikirim ke mana pun.

---

## Daftar isi
1. [Apa yang dikerjakan toolkit ini](#1-apa-yang-dikerjakan-toolkit-ini)
2. [Arsitektur](#2-arsitektur)
3. [Mulai cepat](#3-mulai-cepat)
4. [Alur kerja](#4-alur-kerja)
5. [Skema yang diterapkan](#5-skema-yang-diterapkan)
6. [Hitung-hitungan](#6-hitung-hitungan)
7. [Perintah berguna](#7-perintah-berguna)
8. [Saran](#8-saran)
9. [Keamanan](#9-keamanan)
10. [Kredit](#10-kredit)

Dokumen detail ada di folder [`docs/`](docs/):

| Dokumen | Isi |
|---|---|
| [SETUP.md](docs/SETUP.md) | Instalasi langkah demi langkah (macOS & Linux) |
| [FLOW.md](docs/FLOW.md) | Diagram alur: siklus loop, siklus hidup channel, bot faucet, sinyal klaim |
| [SCHEMES.md](docs/SCHEMES.md) | Penjelasan detail setiap skema dan alasannya |
| [ECONOMICS.md](docs/ECONOMICS.md) | Rumus refill, fee, titik impas miner, contoh angka nyata |
| [CONFIG.md](docs/CONFIG.md) | Semua setelan (environment variable) |
| [LESSONS.md](docs/LESSONS.md) | Insiden nyata yang membentuk desain ini |
| [TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md) | Arti setiap baris log dan cara mengatasi masalah |

---

## 1. Apa yang dikerjakan toolkit ini

| Komponen | File | Fungsi |
|---|---|---|
| **Agent loop** | `bin/flop-loop.mjs` | Membelanjakan saldo ke miner lewat `flop session run`, me-refund channel gagal, mengatur escrow sesuai saldo & fee, **menjaga saldo cukup untuk refund**, dan (sejak v9) **mengklaim refill faucet sendiri** lalu lanjut otomatis |
| **Bot faucet** (opsional sejak v9) | `bin/flop-faucet-loop.zsh` | Bot klaim terpisah. Hanya dipakai dengan `FAUCET=bot`; bawaan v9 sudah mengklaim dari dalam loop |
| **Installer bot (macOS)** | `bin/install-faucet-bot.zsh` | Memasang bot faucet sebagai layanan latar `launchd` |
| Cek saldo & voucher | `bin/flop-voucher.mjs` | Saldo FLOP (free/reserved/frozen) dan voucher Agent, hanya membaca |
| Cek channel | `bin/flop-channel.mjs` | Status satu compute channel, hanya membaca |
| Refund manual | `bin/flop-timeout.mjs` | Menarik kembali escrow channel `open` yang lewat batas waktu, dengan konfirmasi `y` |
| Cari channel | `bin/flop-findchan.mjs` | Mencari ID channel lengkap dari nomor blok, hanya membaca |
| Kirim FLOP | `bin/flop-send.mjs` | Transfer antar wallet milikmu, dengan konfirmasi `y` |

---

## 2. Arsitektur

```mermaid
flowchart LR
    subgraph Komputer kamu
        L[flop-loop.mjs<br/>agent loop]
        F[flop-faucet-loop.zsh<br/>bot faucet]
        K[(agent-hot.json<br/>keystore terenkripsi)]
        S[(loop-state.json)]
        G{{claim-gate<br/>claim-now}}
        CLI[flop CLI resmi]
    end
    O[FLOPMesh<br/>daftar offer miner]
    M[Miner<br/>GPU endpoint]
    C[(FLOP Testnet<br/>chain)]
    FA[faucet.flop.network]

    L -- baca offer --> O
    L -- cek endpoint --> M
    L -- session run --> CLI
    CLI -- buka channel / settle --> C
    CLI -- inference --> M
    L -- baca saldo, fee, channel<br/>refund timeout --> C
    L <-- state --> S
    L -- tulis sinyal --> G
    F -- baca sinyal --> G
    F -- klaim refill --> FA
    FA -- grant FLOP --> C
    L & F & CLI -. pakai .-> K
```

> **Sejak v9 (bawaan `FAUCET=builtin`)** loop mengklaim refill sendiri, jadi bot faucet terpisah tidak diperlukan. Bagian di bawah berlaku untuk mode lama `FAUCET=bot`.

Kedua proses berkomunikasi **lewat dua file kecil** di folder agent:

| File | Dibuat oleh | Artinya |
|---|---|---|
| `claim-gate` | loop, saat start (dihapus saat berhenti) | "Loop sedang belanja. Bot faucet, jangan klaim dulu." |
| `claim-now` | loop, saat saldo habis | "Spend sudah terkumpul. Bot faucet, klaim refill sekarang." |

Dengan cara ini, satu klaim menampung seluruh spend sejak refill terakhir. Hasilnya satu refill 2× yang besar, bukan banyak refill kecil 10 FLOP. Ini penting karena faucet hanya memberi sekitar **3 grant per IP per hari**.

---

## 3. Mulai cepat

Detail lengkap ada di [docs/SETUP.md](docs/SETUP.md).

```bash
# 1. Node.js 22+ dan CLI resmi FLOP
npm install -g @flop-labs/cli@0.12.2

# 2. Clone toolkit
git clone https://github.com/0xAshcry/flop-agent-toolkit.git
cd flop-agent-toolkit

# 3. Folder agent + keystore + password
mkdir -p ~/.flop-agent && chmod 700 ~/.flop-agent
cp /path/ke/keystore-polkadotjs.json ~/.flop-agent/agent-hot.json   # wallet KHUSUS agent
cp config/flop.env.example ~/.flop-agent/flop.env
chmod 600 ~/.flop-agent/agent-hot.json ~/.flop-agent/flop.env
nano ~/.flop-agent/flop.env        # isi FLOP_KEY_PASSWORD

# 4. (Opsional, hanya untuk FAUCET=bot) bot faucet di latar (macOS)
# zsh bin/install-faucet-bot.zsh

# 5. Agent loop (biarkan Terminal terbuka, laptop menyala)
caffeinate -i node bin/flop-loop.mjs
```

Wallet baru yang masih kosong akan mendapat **starter grant 1 FLOP** dari bot faucet. Untuk sesi pertama dengan saldo sekecil itu, ikuti [docs/SETUP.md §5](docs/SETUP.md#5-langkah-pertama-untuk-wallet-baru). Setelah refill 10 FLOP pertama masuk, siklus berjalan sendiri.

---

## 4. Alur kerja

Diagram lengkap ada di [docs/FLOW.md](docs/FLOW.md). Ringkasnya, setiap putaran loop:

```mermaid
flowchart TD
    A([mulai putaran]) --> R{ada channel<br/>yang belum direfund?}
    R -- ya --> R1[tunggu batas waktu +30 blok<br/>dan fee ≤ MAX_FEE_MULT] --> R2["refund: timeout /<br/>expireForceOpen"] --> A
    R -- tidak --> FEE{fee multiplier<br/>> MAX_FEE_MULT?}
    FEE -- ya --> W[tunggu FEE_WAIT_S] --> A
    FEE -- tidak --> MODE["tentukan mode fee:<br/>high / mid / low"]
    MODE --> PLAN[rencana escrow ≈ ⅓ saldo<br/>+ cadangan fee]
    PLAN --> CL{cukup untuk<br/>1 sesi lagi?}
    CL -- tidak --> Q{jatah klaim 24 jam<br/>masih ada?}
    Q -- ya --> CN["tulis claim-now<br/>notifikasi, pause"] --> WR[tunggu refill masuk] --> A
    Q -- tidak --> WQ["notifikasi: jam klaim berikutnya<br/>tunggu"] --> A
    CL -- ya --> PICK["pilih miner: siap, antrean kosong,<br/>pernah sukses, model besar"]
    PICK --> UP{endpoint miner<br/>merespons?}
    UP -- tidak --> SKIP[lewati miner ±1 jam] --> PICK
    UP -- ya --> RUN["flop session run --via force<br/>satu kali"]
    RUN --> OK{settle<br/>kooperatif?}
    OK -- ya --> V[voucher +escrow<br/>spend sejak refill +escrow] --> A
    OK -- tidak --> P[catat channel → antrean refund<br/>miner diistirahatkan 6 jam] --> A
```

---

## 5. Skema yang diterapkan

Penjelasan lengkap tiap skema, termasuk alasan dan angkanya, ada di [docs/SCHEMES.md](docs/SCHEMES.md).

| # | Skema | Masalah yang diselesaikan |
|---|---|---|
| 1 | **Escrow dinamis** (≈⅓ saldo, ada lantai dan batas atas) | Saat saldo kecil, sesi tetap jalan. Saat saldo besar, jumlah sesi per siklus tetap sedikit sehingga biaya buka channel hemat. |
| 2 | **Mode sesuai fee** (high / mid / low) | Saat fee tinggi, miner hanya mau melayani escrow ≥ ±3,2. Saat fee rendah, escrow kecil pun dilayani dan biayanya murah. |
| 3 | **Strategi 3 klaim per 24 jam** | Klaim pertama dimanfaatkan sebagai "bonus" minimal 10 FLOP. Klaim berikutnya menunggu spend terkumpul supaya refill 2×-nya besar. |
| 4 | **Claim gate** (`claim-gate` / `claim-now`) | Bot faucet tidak mengirim request sia-sia, dan setiap klaim menampung seluruh spend. |
| 5 | **Rekam jejak miner + escrow uji** + cek endpoint | Miner terbukti didahulukan dan cukup diistirahatkan 30 menit setelah gagal. Miner baru diuji dulu dengan escrow kecil. Settle yang terlambat tetap dihitung. |
| 6 | **Refund otomatis** + pemindaian channel saat restart | Escrow selalu kembali, termasuk saat loop dihentikan di tengah sesi. |
| 7 | **Refund menunggu fee murah dan +30 blok** | Biaya refund tidak membengkak, dan tidak ada refund "terlalu cepat" yang gagal tapi tetap bayar fee. |
| 8 | **Sesi tidak pernah diulang** | Kegagalan tidak membuka channel baru yang memakan escrow lagi. |
| 9 | **Klaim faucet aman-nonce** | Hasil yang belum pasti dicek ulang dengan nonce yang sama, jadi tidak ada klaim ganda. |
| 10 | **Jeda acak 3–4 menit ke faucet** | Request terlalu sering (±60 detik) membuat IP diblokir Cloudflare sekitar 1 jam. |
| 11 | **Satu instance saja** (lock file) | Dua loop tidak bisa saling tabrak nonce atau saldo. |
| 14 | **Penjaga saldo + faucet bawaan** (v9) | Saldo tidak pernah habis selagi ada channel yang mungkin perlu refund. Saat saldo tidak cukup untuk sesi yang aman, loop langsung mengklaim refill sendiri (menunggu jendela 24 jam, nonce aman, retry saat sibuk/kosong, semua tercatat di log) lalu lanjut belanja begitu refill masuk. |
| 15 | **Voucher berbasis inference** (v9.1) | Sejak 17 Des voucher mengikuti inference yang dibayar (Gn), bukan escrow. Loop meminta jawaban panjang (2048 token), memotong token otomatis per miner kalau jatahnya kurang, dan `ESCROW_MODE=auto` pindah ke escrow minimum kalau aturan refill faucet berubah. |
| 16 | **Konteks dokumen + batas Gn** (v9.2) | Gn diambil dari potongan dokumen nyata (cepat bagi miner) dengan jawaban pendek, bukan output panjang yang sering timeout. Setiap sesi dijaga di bawah 250K Gn (usulan issue #3326); miner yang timeout otomatis diberi batas token lebih kecil. |
| 17 | **Long session multi-turn** (v10) | `SESSION_TURNS=4`: beberapa turn dalam satu channel lewat `LongSession` SDK. Fee open sekali, Gn tumbuh tiap turn, batas fee langsung ke SDK (tanpa patch 50×). Opsional `MODEL_ONLY=qwen/qwen3-14b`. |
| 18 | **Resep 4-turn terbukti** (v10.1) | Prompt penuh ±30–40K token yang sama tiap turn (Gn kuadratik), escrow 0,5, gate kapasitas on-chain, retry turn, rumus Gn yang benar. Satu wallet. |
| 19 | **Aturan faucet terbaru + drain** (v10.2) | `--via offer` bawaan, syarat refill 0,425 FLOP ke miner independen, batas 100 FLOP/24 jam, `agent_daily_cap`/`transfer_failed`, jawaban 32 token di long session, `touch ~/.flop-agent/loop.drain` untuk berhenti rapi. |
| 20 | **Long-haul** (v10.3) | `HAUL_MODE=long` atau `~/.flop-agent/haul.json`: turn per sesi mengikuti `maxTurns` offer (20–400, maks 1024) dan saldo, escrow = voucher yang bisa didapat + 5%, turn dipangkas otomatis kalau jendela allowance miner terlalu kecil. Satu fee open untuk ratusan turn. Satu wallet. |
| 21 | **Snapshot gate + doctor** (v10.4) | Setelah turn 1 worker membaca snapshot kapasitas channel dan memangkas turn supaya semua Gn bisa di-settle; adaptive stop sebelum deadline; flop-miner-doctor untuk melewati miner penuh, ranking OPTIMAL/READY dan audit refill gate; escrow minimum 0,52; profil haul `volume`. Ide dari flop_farmOS oleh @frianowzki. |
| 13 | **Offer bertanda tangan + tracker settle + refund gabungan** (v8) | Lebih sedikit `pendingAck`, miner dipilih dari yang benar-benar sedang settle, dan banyak refund dibayar dengan satu fee. |
| 12 | **Sesi paralel + refund di latar belakang** (v7) | Sesi gagal tidak lagi menahan loop ±20 menit. Beberapa miner dipakai sekaligus, beberapa model (14b/8b/4b/32b) dipilih otomatis, dan transaksi wallet diantrekan supaya nonce tidak tabrakan. |

---

## 6. Hitung-hitungan

Detail ada di [docs/ECONOMICS.md](docs/ECONOMICS.md).

- **Voucher** = escrow yang settle ke miner, **1:1**.
- **Refill faucet** = `max(10, floor(2 × escrow yang settle sejak grant terakhir))`. Terbukti dari 3 refill nyata: spend 6,6 → 13, spend 10,92 → 21, spend 16,92 → 33. Potongan 15% untuk audit/validator tidak mengurangi perhitungan refill.
- **Biaya per sesi** adalah biaya buka channel, yang naik-turun mengikuti *fee multiplier* chain.

Contoh nyata satu sesi sukses (escrow 3,3 FLOP, fee ±58×):

| | FLOP |
|---|---|
| Belanja ke miner (jadi voucher) | 3,30 |
| Biaya buka channel | ±0,48 |
| **Total keluar** | **±3,78** |
| Nilai untuk refill (2 × 3,3) | **6,6** |
| **Bersih** | **±+2,8 FLOP**, ditambah **+3,3 voucher** |

Dalam satu malam nyata: 21 sesi, 10 settle, refill 13 + 21 + 33 = **67 FLOP**, ±48 voucher, dan ±14 FLOP fee. Dua pertiga fee itu berasal dari miner baru yang gagal 0 dari 7, dan ini yang diperbaiki di v6. Detailnya di [ECONOMICS.md §7](docs/ECONOMICS.md#7-hasil-nyata-satu-malam-v5-1314-des-2026).

Sebaliknya, **satu sesi gagal** di fee tinggi menghabiskan sekitar **1,3–1,9 FLOP** untuk biaya buka dan refund, dengan nol voucher. Seluruh desain toolkit ini berfokus untuk **menghindari sesi gagal**.

---

## 7. Perintah berguna

```bash
# rekam jejak miner (sukses/gagal, terbukti/diistirahatkan)
node bin/flop-loop.mjs --stats

# saldo + voucher (hanya baca)
node bin/flop-voucher.mjs <alamat-agent>

# status satu channel (hanya baca)
node bin/flop-channel.mjs 0x<channelId> <alamat-agent>

# cari ID channel lengkap dari nomor blok (hanya baca)
FLOP_RPCS="wss://testnet.flop.network" node bin/flop-findchan.mjs <nomor-blok>

# refund manual satu channel (minta konfirmasi y)
set -a; source ~/.flop-agent/flop.env; set +a
node bin/flop-timeout.mjs 0x<channelId>

# pantau
tail -f ~/flop-loop.log ~/flop-faucet.log
grep -E "SETTLED|CLAIMED|Refill|NOTIFY" ~/flop-loop.log ~/flop-faucet.log | tail -n 20

# status bot faucet
zsh bin/install-faucet-bot.zsh status
```

---

## 8. Saran

1. **Pakai wallet khusus agent.** Jangan pakai wallet miner, validator, atau wallet utama. Miner dan agent **harus berbeda**, karena membeli inference dari miner sendiri tidak dihitung dan melanggar aturan.
2. **Pakai RPC sendiri kalau ada.** RPC publik sering putus di tengah sesi, sehingga escrow nyangkut. Set `LOOP_RPC`.
3. **Jangan menembus batas fee 50× CLI.** Batas itu ada alasannya. Dalam pengujian, menembusnya menghabiskan ±3,7 FLOP untuk fee tanpa satu voucher pun. Lihat [LESSONS.md](docs/LESSONS.md).
4. **Hentikan loop hanya di antara sesi:** setelah baris `SETTLED` atau saat `Paused`, bukan saat `session #… →`. Kalaupun terlanjur, loop akan menemukan dan me-refund channel-nya saat dijalankan lagi.
5. **Jangan memasang ulang bot faucet saat log terakhirnya `unknown outcome`.** Nonce yang sedang ditunggu hanya ada di memori.
6. **Escrow kecil hanya berguna saat fee rendah.** Saat fee tinggi, escrow di bawah titik impas miner (±3,2 pada fee ±60×) hampir pasti tidak dilayani. Pantau titik impas di [Silk Nodes · Hotspot](https://flop.silknodes.io/miners).
7. **Jaga Mac tetap menyala.** Pakai `caffeinate -i`, charger tercolok, dan tutup laptop terbuka. Di Linux, jalankan di `tmux` atau `systemd`.
8. **Cek angka di Flopscan.** Lihat "Inference spent" dan "Compute Channels" di halaman akunmu di [testnet.flopscan.io](https://testnet.flopscan.io).

---

## 9. Keamanan

- Keystore **terenkripsi** (format Polkadot.js JSON) dengan `chmod 600`. Password hanya ada di `flop.env` (`chmod 600`).
- `.gitignore` sudah mengecualikan keystore, `flop.env`, state, dan log. **Jangan commit file rahasia.**
- Jangan pernah membagikan seed, keystore, password, atau URL webhook. Tim FLOP tidak akan pernah memintanya.
- Tidak ada VPN, proxy, CAPTCHA bypass, atau farming banyak wallet. Satu orang, satu agent, sesuai aturan faucet.
- Semua transaksi dikirim lewat CLI resmi `@flop-labs/cli` atau library `@polkadot` yang dibawa CLI itu.

---

## 10. Kredit

- Ide sesi langsung, script refund, dan tutorial faucet: [qlueID/flop-testnet-toolkit](https://github.com/qlueID/flop-testnet-toolkit) (MIT).
- Daftar offer miner: [FLOPMesh](https://flopmesh.com).
- Statistik miner dan titik impas escrow: [Silk Nodes · Hotspot](https://flop.silknodes.io).
- Offer bertanda tangan, refund gabungan, finalize `Settling`, RPC PublicNode: [khenzarr/flop-agent](https://github.com/khenzarr/flop-agent).
- Statistik settle per miner: [flop.trackingport.com](https://flop.trackingport.com/api/miners).
- Tips komunitas: jeda faucet ramah Cloudflare, memilih miner yang siap, reclaim lalu pindah miner.

Lisensi: [MIT](LICENSE).
