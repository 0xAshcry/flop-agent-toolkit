# Instalasi (SETUP)

## Kebutuhan
- **Node.js 22+** (`node -v`)
- **CLI resmi FLOP:** `npm install -g @flop-labs/cli@0.12.2`, lalu cek dengan `flop --version`. Loop v10.2 diuji dengan 0.12.2 dan memberi peringatan kalau versinya berbeda (`TESTED_CLI`).
- macOS (`zsh`, `launchd`) atau Linux (`zsh`/`bash`, `tmux` atau `systemd`)
- Satu **wallet khusus agent** dalam format keystore Polkadot.js JSON yang terenkripsi

## 1. Wallet agent

Buat wallet baru di ekstensi Polkadot.js, Talisman, atau SubWallet, lalu **export JSON** dengan password yang kuat. Pastikan file-nya berisi kolom `encoded` dan `encoding`:

```bash
jq 'keys' wallet-export.json      # harus ada "encoded", "encoding", "address", "meta"
```

Aturan:
- **Jangan** memakai wallet miner, validator, atau wallet utama. Agent dan miner harus berbeda.
- Satu orang, satu agent. Membuat banyak wallet untuk memanen starter grant melanggar aturan faucet.

## 2. Folder agent

```bash
mkdir -p ~/.flop-agent && chmod 700 ~/.flop-agent
cp wallet-export.json ~/.flop-agent/agent-hot.json
cp config/flop.env.example ~/.flop-agent/flop.env
chmod 600 ~/.flop-agent/agent-hot.json ~/.flop-agent/flop.env
nano ~/.flop-agent/flop.env          # isi FLOP_KEY_PASSWORD
```

Uji keystore dan saldo (hanya membaca):
```bash
node bin/flop-voucher.mjs <alamat-agent>
```

## 3. Bot faucet

### macOS (launchd)
```bash
zsh bin/install-faucet-bot.zsh            # pasang dan nyalakan
zsh bin/install-faucet-bot.zsh status     # status dan log terakhir
zsh bin/install-faucet-bot.zsh stop       # matikan
```

Installer menyalin `flop-faucet-loop.zsh` ke `~/.flop-agent/`. Setiap kali mengubah script, **jalankan installer lagi**, tapi pastikan dulu log terakhirnya **bukan** `unknown outcome`.

### Linux (tmux)
```bash
sudo apt install -y zsh tmux
tmux new -s faucet 'zsh bin/flop-faucet-loop.zsh'
# lepas: Ctrl+B lalu D   ·   kembali: tmux attach -t faucet
```

### Linux (systemd, user service)
```ini
# ~/.config/systemd/user/flop-faucet.service
[Unit]
Description=FLOP faucet bot
After=network-online.target

[Service]
ExecStart=/usr/bin/zsh %h/flop-agent-toolkit/bin/flop-faucet-loop.zsh
Restart=on-failure
RestartSec=300

[Install]
WantedBy=default.target
```
```bash
systemctl --user daemon-reload
systemctl --user enable --now flop-faucet
loginctl enable-linger "$USER"     # tetap jalan setelah logout
```

## 4. Agent loop

```bash
# macOS — caffeinate menjaga Mac tidak tidur (tutup laptop tetap harus terbuka)
caffeinate -i node bin/flop-loop.mjs

# Linux
tmux new -s loop 'node bin/flop-loop.mjs'
```

Notifikasi macOS muncul otomatis. Untuk Discord, isi `DISCORD_WEBHOOK` di `flop.env`.

## 5. Langkah pertama untuk wallet baru

1. Bot faucet mengklaim **starter grant 1 FLOP**. Syaratnya saldo wallet nol.
2. Dengan saldo 1 FLOP, cadangan bawaan (0,8) terlalu besar untuk sesi 0,5. Untuk sesi pertama, jalankan loop dengan cadangan kecil dan hanya saat fee rendah:
   ```bash
   RESERVE=0.3 MAX_FEE_MULT=20 caffeinate -i node bin/flop-loop.mjs
   ```
3. Setelah sesi 0,5 settle, loop meminta klaim bonus dan menerima **10 FLOP**.
4. Hentikan loop (setelah `Refill arrived`), lalu jalankan lagi dengan setelan bawaan. Dari situ siklus berjalan sendiri. Lihat [FLOW.md](FLOW.md).

Kalau loop berhenti di `Paused` padahal belum ada satu pun sesi yang settle, faucet tidak akan memberi refill (belum ada spend). Turunkan `RESERVE`, atau isi sedikit FLOP ke wallet agent.

## 6. Pembaruan

```bash
git pull
zsh bin/install-faucet-bot.zsh          # macOS, hanya kalau log terakhir bot bukan "unknown outcome"
# hentikan loop di antara sesi (setelah SETTLED / saat Paused), lalu jalankan lagi
```
