# OffMiner

Game mining di Robinhood Chain (chain id 4663). Papan berisi 30 saham AS. Pemain men-deploy ETH ke saham pilihan;
tiap ronde (default 60 detik) satu saham "strike": penambangnya membagi ETH seluruh ronde (dipotong fee 10%) dan
menambang OFFM, token dengan suplai maksimum 21 juta yang emisinya halving tiap 210.000 ronde.

```
contracts/   Solidity (Foundry): OffMiner.sol, OffMinerToken.sol, tes, script deploy
web/         situs statis: index (landing), mine (papan), vault (staking), docs
keeper/      bot Node yang memanggil crank() saat ronde perlu ditutup atau diselesaikan
tools/       build ABI + viem, server lokal, deploy lokal, pencatat alamat kontrak
```

## Cara kerjanya (singkat)

| Bagian | Isi |
| --- | --- |
| Ronde | `deploy(tileMask, amountPerTile)` memilih saham lewat bitmask 30 bit. Setelah waktunya habis, siapa pun bisa `crank()`. |
| Acak | Hash blok L2 pertama setelah ronde tutup (`ArbSys.arbBlockHash`), dicampur entropi semua deploy di ronde itu. Kalau hash sudah lewat 250 blok, target dipindah ke blok berikutnya. |
| Pembagian ETH | 90% ke penambang saham yang strike (pro-rata). Fee 10%: setengah ke Vault, setengah ke treasury. Kalau saham yang strike kosong, ETH ronde itu menggulung ke pot ronde berikutnya. |
| OFFM per ronde | 50 OFFM, halving tiap 210.000 ronde. 70% ke penambang saham yang strike, 20% ke Mother Lode, 10% ke Vault. |
| Lucky Strike | Peluang 1 dari 4: seluruh bagian OFFM penambang jatuh ke satu orang (berbobot sesuai deposit). |
| Mother Lode | Peluang 1 dari 625: jackpot OFFM yang terkumpul dibagi ke penambang saham yang strike. |
| Stock Veins | Owner bisa memasang token saham Robinhood ke sebuah tile; tiap kali tile itu strike, penambangnya dapat bagian token saham dari cadangan kontrak. |
| Vault | Stake OFFM, terima setengah fee ETH dan 10% OFFM setiap ronde. Tanpa lock-up. |

Tidak ada admin yang memilih pemenang. Owner hanya bisa mengubah fee (maks 15%), deposit minimum (maks 1 ETH),
treasury, vein, dan menjeda deploy baru (claim dan unstake tetap jalan).

## Yang sudah diuji

- `forge test`: 21 tes lulus, termasuk fuzz solvency (kontrak selalu memegang cukup ETH untuk semua klaim).
- `bash tools/fork-test.sh`: alur penuh pada fork Robinhood Chain mainnet, memakai kontrak yang ter-deploy dan state aslinya
  (deploy, keeper menutup dan menyelesaikan ronde, claim ETH dan OFFM, stake dan claim Vault, fee ke treasury).
  12/12 lulus. Tanpa ETH sungguhan: dompet uji dibuat baru dan hanya diisi di fork.
- End-to-end di anvil lokal (dengan ArbSys tiruan di 0x64) lewat browser: deploy, strike, claim, rollover,
  stake/claim Vault, Stock Vein + withdraw token saham.
- Mainnet Robinhood Chain: chain id, `arbBlockNumber` dan `arbBlockHash` di 0x64 dicek langsung dari RPC.
## Live di Robinhood Chain mainnet

| | Alamat |
| --- | --- |
| OffMiner | [`0xdF91689AEd5F4C0FD633a358DfB63bc180Bb78aB`](https://robinhoodchain.blockscout.com/address/0xdF91689AEd5F4C0FD633a358DfB63bc180Bb78aB) |
| OFFM | [`0x3735D8868ACD60CA0c01aD7eB8bfC7393ce0c2aA`](https://robinhoodchain.blockscout.com/address/0x3735D8868ACD60CA0c01aD7eB8bfC7393ce0c2aA) |
| Owner | `0x3595898412Fc3B1ab6405bD7bF5DaB5203f2Ff63` (juga treasury sampai blok 141002460) |
| Treasury: OffmFeeShare (bagian treasury ke staker $OFFM) | [`0xBb39E8f597800d6c3F14B8B85D1D646F9FA08B11`](https://robinhoodchain.blockscout.com/address/0xBb39E8f597800d6c3F14B8B85D1D646F9FA08B11) |

Di-deploy di blok 140897005, tx `0xf82d597d732cb607c5975d7bd62273b169908e7010b812778199951ae14e1bed`.
Source kedua kontrak terverifikasi di Sourcify (exact match):
[OffMiner](https://repo.sourcify.dev/4663/0xdF91689AEd5F4C0FD633a358DfB63bc180Bb78aB),
[OFFM](https://repo.sourcify.dev/4663/0x3735D8868ACD60CA0c01aD7eB8bfC7393ce0c2aA).
Situs: https://offminer.com

## Jalankan lokal

Butuh Node 20+, [Foundry](https://book.getfoundry.sh/getting-started/installation), dan `jq`.

```bash
npm install
(cd contracts && forge build)       # kompilasi kontrak
npm run build                       # ABI dari Foundry + bundle viem untuk browser
anvil --block-time 1                # terminal 1
bash tools/deploy-local.sh          # terminal 2: deploy ke anvil, tulis alamat ke web/assets/js/deployments.js
NET=local KEEPER_KEY=<private key anvil mana pun> CRANK_EMPTY=1 npm run keeper   # terminal 3
npm run serve                       # buka http://localhost:5173/?net=local&burner=1
```

`?burner=1` (atau 2, 3) memakai akun tes anvil yang ditandatangani di halaman, tanpa wallet. Hanya untuk lokal.

## Deploy ke Robinhood Chain mainnet

1. **RPC.** Endpoint resmi `https://rpc.mainnet.chain.robinhood.com` diblokir di beberapa ISP (termasuk koneksi
   tempat proyek ini dibuat). Mirror publik `https://robinhood.drpc.org` jalan tapi dibatasi rate. Untuk produksi,
   pakai provider berbayar (Alchemy, QuickNode, dRPC berbayar) dan taruh URL-nya paling depan di
   `NETWORKS.robinhood.rpcUrls` di `web/assets/js/config.js`.

   ```bash
   export RPC_URL=https://robinhood.drpc.org
   ```

2. **Wallet deployer.** Deployer: `0x3595898412Fc3B1ab6405bD7bF5DaB5203f2Ff63`. Isi dengan ETH di Robinhood Chain
   (bridge dari Ethereum). Deploy kontrak butuh ~5,4 juta gas × 0,02 gwei ≈ 0,00011 ETH (data L1 di chain ini
   bertarif 0); 0,003 ETH sudah cukup untuk deploy plus beberapa transaksi admin. Simpan kuncinya di keystore
   Foundry, jangan di file atau chat:

   ```bash
   cast wallet import offminer-deployer --interactive
   ```

   Jalan pintas untuk langkah 2–4: `bash tools/deploy-mainnet.sh` mengimpor key ke keystore kalau belum ada, menunggu
   saldo masuk, men-deploy, lalu mencatat alamatnya di `web/assets/js/deployments.js`.

3. **Deploy kontrak.** `TREASURY` opsional (default alamat deployer), `ROUND_DURATION` opsional (default 60 detik).

   ```bash
   cd contracts
   forge script script/Deploy.s.sol --rpc-url $RPC_URL --broadcast \
     --account offminer-deployer --sender 0x3595898412Fc3B1ab6405bD7bF5DaB5203f2Ff63
   cd ..
   ```

   Log-nya mencetak alamat `OffMiner` dan `OFFM token`. Catat juga nomor bloknya (`cast block-number --rpc-url $RPC_URL`).

4. **Catat alamat untuk situs dan keeper:**

   ```bash
   node tools/set-deployment.js robinhood <alamat OffMiner> <alamat OFFM> <nomor blok>
   ```

5. **Jalankan keeper.** Keeper memanggil `crank()` saat ronde yang berisi ETH habis waktunya, lalu sekali lagi untuk
   menyelesaikannya (sekitar 67 ribu + 162 ribu gas, kurang dari 0,000005 ETH per ronde yang dimainkan). Ronde kosong
   dibiarkan: deploy berikutnya menutupnya sendiri dan membuka ronde baru, jadi papan yang sepi tidak memakan gas.
   Keeper tidak punya hak khusus; siapa pun bisa menjalankannya, dan tombol "Advance the round" di papan muncul kalau
   ronde macet.

   Keeper mencoba RPC resmi dulu, lalu `offminer.com/rpc`, lalu mirror drpc, dan tidur sampai ronde berakhir.

   Di Mac ini, dengan keystore Foundry (password diketik di terminal; `caffeinate` menahan Mac agar tidak tidur):

   ```bash
   caffeinate -i env KEEPER_ACCOUNT=offminer-deployer npm run keeper
   ```

   Di server yang selalu hidup (VPS, Railway, Fly), pakai wallet terpisah yang hanya berisi ETH untuk gas, dan simpan
   key-nya sebagai secret `KEEPER_KEY`:

   ```bash
   KEEPER_KEY=0x... npm run keeper
   ```

6. **Hosting situs.** Folder `web/` statis murni, tanpa build. Situs ini di-host di Vercel (`vercel.json` menunjuk ke
   `web/`, URL tanpa `.html`, `www` dialihkan ke domain utama). Setelah langkah 4, commit `deployments.js` dan
   deploy ulang:

   ```bash
   git add web/assets/js/deployments.js && git commit -m "Record mainnet deployment" && git push
   vercel deploy --prod
   ```

7. **(Opsional) Stock Veins dengan token saham asli.** Kirim token saham Robinhood ke alamat OffMiner, lalu pasang
   ke tile-nya. Contoh NVDA (tile 2) dan GOOGL (tile 3), 18 desimal:

   ```bash
   NVDA=0xd0601ce157db5bdc3162bbac2a2c8af5320d9eec
   GOOGL=0x2e0847e8910a9732eb3fb1bb4b70a580adad4fe3
   cast send $NVDA "transfer(address,uint256)" <OffMiner> 1ether --rpc-url $RPC_URL --account deployer
   cast send <OffMiner> "setVein(uint256,address,uint96)" 2 $NVDA 0.01ether --rpc-url $RPC_URL --account deployer
   ```

   Urutan tile ada di `web/assets/js/stocks.js` (0 = AAPL … 29 = BA). Cek dulu alamat token saham di
   [explorer](https://robinhoodchain.blockscout.com) sebelum dipakai. Token saham Robinhood tidak tersedia untuk
   pengguna di AS, Inggris, Kanada, Swiss, dan UEA; pastikan pembagiannya sesuai aturan di wilayah Anda.

8. **Verifikasi kontrak** di Blockscout (opsional tapi disarankan):

   ```bash
   cd contracts
   forge verify-contract <OffMiner> src/OffMiner.sol:OffMiner --chain-id 4663 \
     --verifier blockscout --verifier-url https://robinhoodchain.blockscout.com/api/ \
     --constructor-args $(cast abi-encode "constructor(address,uint64)" <treasury> 60)
   ```

## Model kepercayaan dan risiko

- Keacakan berasal dari hash blok Robinhood Chain. Chain ini Arbitrum Orbit dengan satu sequencer; sequencer secara
  teori bisa memengaruhi urutan atau isi blok. Untuk taruhan kecil ini wajar, untuk taruhan besar pertimbangkan VRF
  (mis. Chainlink, jika sudah tersedia di chain ini).
- Kontrak belum diaudit. Mulai dengan deposit minimum kecil dan batasi promosi sampai ada audit.
- Ini game peluang. Cek aturan perjudian dan sekuritas di wilayah tempat situs ditawarkan sebelum peluncuran publik.

## Aset

- Logo saham: logo publik perusahaan (SVG dari assets.parqet.com, HOOD dari nvstly), dipakai hanya untuk
  mengenali saham. Merek tetap milik pemiliknya.
- Logo helm OffMiner, gambar gudang mining untuk hero dan footer: aset milik proyek ini (dari pemilik proyek).
  Logo dibuat ulang sebagai SVG di `web/assets/img/logo.svg` dan `web/favicon.svg`.
- Gambar Vault dan kartu produk dirender dengan three.js; tidak menyalin aset offrouter.org.
- Font: Archivo, Inter Tight, Geist Mono (SIL Open Font License), di-host sendiri.
