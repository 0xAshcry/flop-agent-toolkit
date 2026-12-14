# Alur kerja (FLOW)

Dokumen ini menjelaskan **apa yang terjadi, dalam urutan apa, dan kenapa**. Semua diagram memakai Mermaid, jadi langsung tergambar di GitHub.

- [1. Siklus besar: belanja → voucher → refill](#1-siklus-besar)
- [2. Satu putaran `flop-loop.mjs`](#2-satu-putaran-flop-loopmjs)
- [3. Siklus hidup satu sesi dan channel](#3-siklus-hidup-satu-sesi-dan-channel)
- [4. Refund otomatis](#4-refund-otomatis)
- [5. Bot faucet](#5-bot-faucet)
- [6. Sinyal klaim antara loop dan bot faucet](#6-sinyal-klaim-antara-loop-dan-bot-faucet)
- [7. Saat loop dihentikan atau di-restart](#7-saat-loop-dihentikan-atau-di-restart)

---

## 1. Siklus besar

```mermaid
flowchart LR
    A[Saldo FLOP] -->|escrow ke miner| B[Sesi inference]
    B -->|settle kooperatif| C[Agent Voucher<br/>1:1 dengan escrow]
    B -->|escrow dibayar ke miner| D[Spend tercatat<br/>untuk faucet]
    D -->|klaim| E[Refill = max 10, floor 2 × spend]
    E --> A
```

- **Voucher** adalah "hasil panen". Voucher hanya bertambah saat sesi settle.
- **Refill** adalah "bahan bakar" untuk putaran berikutnya. Faucet hanya memberi refill kalau ada spend baru yang settle sejak grant terakhir (minimal 0,425 FLOP setelah potongan 15%, setara escrow 0,5).

---

## 2. Satu putaran `flop-loop.mjs` (v7: penjadwal + refunder)

Sejak v7 ada dua proses di dalam loop yang jalan bersamaan. **Penjadwal** memulai sesi baru, sampai `PARALLEL` sesi sekaligus. **Refunder** di latar belakang mengurus antrean channel yang gagal. Kalau satu langkah penjadwal memutuskan "tunggu", putaran selesai dan dimulai lagi setelah jeda, sementara sesi yang sudah jalan tetap berlanjut.

```mermaid
flowchart TD
    S([putaran penjadwal]) --> B[baca saldo free<br/>& catat refill yang baru masuk]
    B --> SLOT{sesi jalan < PARALLEL<br/>dan sudah STAGGER_S<br/>sejak sesi terakhir?}
    SLOT -- tidak --> SW[tunggu 5 detik] --> S
    SLOT -- ya --> F{fee multiplier<br/>> MAX_FEE_MULT?}
    F -- ya --> FW[tunggu FEE_WAIT_S] --> S
    F -- tidak --> MD["mode fee:<br/>high > 45× · mid 20–45× · low < 20×"]
    MD --> PL["escrow = min(⅓ saldo, maks yang terjangkau)<br/>lantai sesuai mode, batas ESCROW_MAX<br/>cadangan ditahan per sesi yang jalan"]
    PL --> NEED{"perlu klaim?<br/>(hanya saat tidak ada sesi jalan<br/>dan antrean refund kosong)"}
    NEED -- ya --> CN[tulis claim-now<br/>notifikasi · pause] --> S
    NEED -- tidak --> CAP{sesi hari ini<br/>< MAX_SESSIONS_PER_DAY?}
    CAP -- tidak --> CW[tunggu hari UTC berikutnya] --> S
    CAP -- ya --> PK["pilih miner yang belum dipakai slot lain<br/>MODEL_RANK · rekam jejak · cek endpoint"]
    PK --> NO{ada miner siap?}
    NO -- tidak --> NW[tunggu 30 detik – 2 menit] --> S
    NO -- ya --> RUN["mulai sesi di slot baru<br/>(kunci transaksi wallet OPEN_HOLD_S)"] --> S
    RUN -.-> RES{hasil sesi}
    RES -- "cooperative + settle_tx" --> OK[SETTLED ✅<br/>spend sejak refill += escrow]
    RES -- "tidak ada channel dibuka<br/>(fee/nonce)" --> FM[tidak dihitung<br/>miner tidak disalahkan]
    RES -- lainnya --> BAD[miner diistirahatkan<br/>channel → antrean refund<br/>slot langsung bebas]
    BAD -.-> RQ[[Refunder latar belakang<br/>tiap REFUND_POLL_S, lihat bagian 4]]
```

---

## 3. Siklus hidup satu sesi dan channel

`flop session run --via force` membuka **compute channel** on-chain, mengunci escrow, lalu berbicara dengan miner.

```mermaid
stateDiagram-v2
    [*] --> pendingAck: forceOpen - escrow terkunci, bayar biaya buka
    pendingAck --> open: miner forceAck
    pendingAck --> expired: lewat ackDeadline - expireForceOpen, refund penuh
    open --> settled: settle kooperatif - miner dibayar, voucher masuk
    open --> timedout: lewat openedAt + maxDuration - timeout, refund penuh
    settled --> [*]
    expired --> [*]
    timedout --> [*]
```

| Status | Artinya | Siapa yang bertindak |
|---|---|---|
| `pendingAck` | Channel dibuka, miner belum konfirmasi | Miner harus `ack`. Kalau tidak, agent me-refund setelah `ackDeadline`. |
| `open` | Miner sudah konfirmasi, inference berjalan | CLI menyelesaikan sesi lalu `settle`. Kalau macet, agent me-refund setelah `maxDuration`. |
| `settled` | Miner dibayar | Selesai. Voucher dan spend tercatat. |
| `timedout` / `expired` | Escrow kembali penuh ke agent | Selesai. Yang hilang hanya biaya buka dan biaya refund. |

Escrow **tidak pernah hilang** karena sesi gagal. Yang hilang hanya biaya transaksinya.

---

## 4. Refund otomatis

```mermaid
flowchart TD
    A[channel di antrean refund] --> B{channel masih ada?}
    B -- tidak / closed --> Z([selesai, hapus dari antrean])
    B -- ya --> C{bukan milik wallet ini?}
    C -- ya --> Z
    C -- tidak --> D{status}
    D -- open --> E["batas = openedAt + maxDuration + 30 blok<br/>tx = timeout"]
    D -- pendingAck --> F["batas = openedAt + ackWindow + 5 blok<br/>tx = expireForceOpen"]
    E & F --> G{blok sekarang ≥ batas?}
    G -- tidak --> GW[tunggu, maks 10 menit] --> A
    G -- ya --> H{fee multiplier ≤ MAX_FEE_MULT?}
    H -- tidak --> HW["tunggu: escrow aman,<br/>miner tidak bisa mengambilnya lagi"] --> A
    H -- ya --> I{saldo free ≥ fee × 1,1?}
    I -- tidak --> IW[notifikasi: isi ±fee ke agent<br/>cek lagi tiap 10 menit] --> A
    I -- ya --> J[kirim tx, tunggu finalized] --> Z
```

Kenapa **+30 blok**: refund yang dikirim tepat di batas waktu pernah ditolak chain dengan `SessionNotExpired`, tapi fee transaksinya **tetap terpotong**. Jeda 30 blok (±1 menit) menghindari kejadian itu.

---

## 5. Bot faucet

```mermaid
flowchart TD
    S([putaran bot]) --> GT{claim-gate ada<br/>dan pemiliknya masih hidup?}
    GT -- gate basi --> RM[hapus gate & claim-now] --> S
    GT -- "ya, tanpa claim-now,<br/>tanpa nonce tertunda" --> HOLD[diam 5 menit<br/>tidak ada request ke faucet] --> S
    GT -- tidak / claim-now ada --> REQ["flop faucet request<br/>pakai nonce tertunda kalau ada"]
    REQ --> R{hasil}
    R -- ok --> CL[CLAIMED ✅<br/>hapus claim-now<br/>tunggu 10–15 menit] --> S
    R -- outcome unknown --> UN[simpan nonce<br/>cek ulang dengan nonce SAMA<br/>backoff 3 → 6 → … 30 menit] --> S
    R -- "503 antrean penuh<br/>(not forwarded)" --> BZ[jeda acak 3–4 menit<br/>nonce baru boleh] --> S
    R -- "403 spend belum cukup" --> SP[cek lagi 20–25 menit] --> S
    R -- "batas wallet / IP" --> CAP[tunggu next_free_at<br/>atau 1 jam] --> S
    R -- "password / keystore salah" --> STOP([berhenti, perlu diperbaiki])
```

Aturan nonce:
- **Hasil belum pasti** (`FAUCET_OUTCOME_UNKNOWN`): request mungkin sudah sampai ke faucet. Bot **wajib** memakai nonce yang sama. Faucet akan mengonfirmasi klaim lama, bukan membayar dua kali.
- **"Not forwarded"** (503 antrean penuh): request tidak pernah sampai ke faucet, jadi nonce baru aman dipakai.

---

## 6. Sinyal klaim antara loop dan bot faucet

```mermaid
sequenceDiagram
    participant L as flop-loop.mjs
    participant FS as file sinyal
    participant B as bot faucet
    participant FA as faucet
    participant C as chain

    L->>FS: tulis claim-gate (pid)
    loop selama saldo cukup
        L->>C: sesi → settle (voucher +escrow)
        B->>FS: cek: gate ada, claim-now tidak → diam
    end
    L->>FS: tulis claim-now (saldo tak cukup)
    L-->>L: pause, notifikasi
    B->>FS: claim-now ada
    B->>FA: faucet request
    FA->>C: grant 2 × spend (min 10)
    B->>FS: hapus claim-now
    L->>C: saldo naik ≥ 1 → "Refill arrived"
    L->>FS: hapus claim-now (kalau masih ada)
    L-->>L: lanjut belanja
    Note over L,FS: Saat loop berhenti (Ctrl+C), claim-gate & claim-now dihapus,<br/>bot faucet kembali ke mode biasa (klaim kapan pun memenuhi syarat).
```

---

## 7. Saat loop dihentikan atau di-restart

```mermaid
flowchart TD
    A[sebelum session run:<br/>simpan inflight = blok awal] --> B[CLI berjalan]
    B --> C{loop dihentikan<br/>di tengah sesi?}
    C -- tidak --> D[hasil diproses, inflight dihapus]
    C -- ya --> E[restart loop]
    E --> F["pindai blok sejak inflight.startBlock<br/>(25 blok paralel)"]
    F --> G[channel milik wallet yang masih ada<br/>→ antrean refund]
```

Kamu juga bisa memaksa pemindaian dengan `--scan-from <blok>`. Ini berguna kalau channel tertinggal dari versi lama atau script lain.
