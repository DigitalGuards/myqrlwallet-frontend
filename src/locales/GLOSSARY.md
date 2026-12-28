# Wallet translation glossary

| English         | Deutsch                  | Español               | Русский              | 简体中文   |
| --------------- | ------------------------ | --------------------- | -------------------- | ---------- |
| recovery phrase | Wiederherstellungsphrase | frase de recuperación | фраза восстановления | 恢复短语   |
| PIN             | PIN                      | PIN                   | PIN                  | PIN        |
| transfer        | Überweisung              | transferencia         | перевод              | 转账       |
| receive         | empfangen                | recibir               | получить             | 收款       |
| account         | Konto                    | cuenta                | аккаунт              | 账户       |
| wallet          | Wallet                   | billetera             | кошелёк              | 钱包       |
| token           | Token                    | token                 | токен                | 代币       |
| network fee     | Netzwerkgebühr           | comisión de red       | комиссия сети        | 网络手续费 |
| Mainnet         | Hauptnetz                | Red principal         | Основная сеть        | 主网       |
| Testnet         | Testnetz                 | Red de prueba         | Тестовая сеть        | 测试网     |
| seed            | Seed                     | semilla               | сид                  | 种子       |

A menu entry, the button that opens a page and the title of that page carry the same word. Those words live once in `common.json`: Home, Accounts, Send, Tools, Contacts, dApps, Create a token and Settings.

Quanta, QRL, QRL 2.0, MyQRLWallet, addresses and token names/symbols remain unchanged. A seed may be represented by a recovery phrase or a hex seed; preserve the representation named by each security prompt. German uses neutral instructions, Spanish uses tú, and Russian uses вы. Inflect terms naturally within sentences.

Keep warnings complete, including the required action, credential, affected account and consequences of failure. Amounts, dates and numbers retain the wallet's existing formatting.

Network names use the localized production/testing pair in each language, as commonly used in wallet network selectors. German uses Hauptnetz/Testnetz, Spanish Red principal/Red de prueba, Russian Основная сеть/Тестовая сеть, and Simplified Chinese 主网/测试网. Use the same pair in Settings, connection badges and built-in full names. English badges retain MAINNET/TESTNET from the original wallet. Uppercase badge labels where the script has case. Keep QRL, version identifiers and custom network data unchanged.

Reference terminology: [MetaMask German catalog](https://github.com/MetaMask/metamask-extension/blob/main/app/_locales/de/messages.json), [Spanish catalog](https://github.com/MetaMask/metamask-extension/blob/main/app/_locales/es_419/messages.json), [Russian catalog](https://github.com/MetaMask/metamask-extension/blob/main/app/_locales/ru/messages.json), and [Simplified Chinese catalog](https://github.com/MetaMask/metamask-extension/blob/main/app/_locales/zh_CN/messages.json). Wallets also use transliterations in Russian; this wallet consistently uses the localized pair above.

| English          | Deutsch                | Español                | Русский         | 简体中文 |
| ---------------- | ---------------------- | ---------------------- | --------------- | -------- |
| gas              | Gas                    | gas                    | газ             | gas      |
| approval         | Genehmigung            | aprobación             | одобрение       | 批准     |
| confirmation     | Bestätigung            | confirmación           | подтверждение   | 确认     |
| broadcast        | an das Netzwerk senden | difundir               | передать в сеть | 广播     |
| recipient        | Empfänger              | destinatario           | получатель      | 收款人   |
| contacts         | Kontakte               | contactos              | контакты        | 联系人   |
| signer           | Signer                 | firmante               | модуль подписи  | 签名器   |
| transaction hash | Transaktionshash       | hash de transacción    | хеш транзакции  | 交易哈希 |
| reverted         | rückgängig gemacht     | revertida              | отменена        | 已回滚   |

Approval authorizes a signer request. Broadcast submits a signed transaction to the network. Confirmation records inclusion and the execution outcome. Preserve these separate stages and every instruction to check History or the explorer before sending again. Gas is execution work; a network fee is its monetary cost. Keep technical service reasons verbatim when the wallet does not own their wording. QNS and QRNS names and network identifiers are data.

For account setup, English mnemonic/seed phrase labels refer to the recovery phrase in the glossary. Translate the surrounding UI only: the recovery words, their order, hex bytes (including `0x`), addresses, file contents and user-entered credentials remain unchanged. Wallet-file passwords, transaction PINs, browser extension unlock passwords and device security credentials are distinct credentials. Keep each owner and purpose explicit.

For device credential recovery, preserve every condition: independently usable backups for every wallet, earlier network profiles, keeping all data if any backup is missing, authentication and confirmation before permanent native removal, and retaining the original browser profile until every wallet is recovered. Encrypted and unencrypted wallet downloads must remain distinguishable, and the prohibition on sharing an unencrypted wallet file is absolute.

| English | Deutsch | Español  | Русский | 简体中文 |
| ------- | ------- | -------- | ------- | -------- |
| pair    | koppeln | vincular | связать | 配对     |

Pairing establishes an encrypted channel and requires a separate account-access approval. Account approval exposes an address. Keep these scopes distinct. DApp-supplied names, origins and addresses retain their exact rendering and visual-control escaping. Unknown pairing errors remain verbatim. In Simplified Chinese, use 区块浏览器 for a block explorer and 浏览器 for the web browser.

| English    | Deutsch        | Español     | Русский          | 简体中文 |
| ---------- | -------------- | ----------- | ---------------- | -------- |
| supply     | Menge          | suministro  | объём выпуска    | 供应量   |
| decimals   | Dezimalstellen | decimales   | десятичные знаки | 小数位数 |
| mint       | erzeugen       | emitir      | выпускать        | 增发     |
| owner      | Besitzer       | propietario | владелец         | 所有者   |
| token ID   | Token-ID       | ID de token | ID токена        | 代币 ID  |
| collection | Sammlung       | colección   | коллекция        | 集合     |

Supply is the number of issued tokens; decimals specify fractional precision. Minting issues additional tokens. Maximum supply, maximum wallet holdings and the per-transaction limit are distinct quantities. NFT ownership means holding a token. Owner enumeration lists an account's token IDs. A collection groups tokens under one contract, and a token ID identifies an item within that contract. Translate these labels while preserving every supplied identifier, amount, name and metadata value. ERC-721 transfers always use 1 token; ERC-1155 uses the entered integer amount. Keep self-send prohibitions, PIN authorization, account/seed mismatch recovery and extension-signing availability conditions complete.

For dApp review, a signed domain is the signature's application/domain context. Keep its field names and full nested paths, chain IDs and values verbatim. A domain without a chain ID produces a signature without chain binding. A mismatching domain chain requires the user to expect that chain. A failed network read blocks approval until a successful retry. A signed challenge can authenticate as the user; preserve both the trust restriction and that consequence.

Raw signed bytes are the exact message bytes. An empty message has zero bytes; whitespace-only or invisible text still has bytes to review as hexadecimal. Preserve this distinction and the SHAKE256 digest's 64-byte size. The visibility hint requires every detail to appear on screen before authorization or connection. It makes no claim that the user has understood the content. German uses Betrag for transaction amount and Erlauben for the approval action; Genehmigung remains the approval noun. These labels retain their full monetary and authorization meaning at narrow widths. Russian uses Снова for Retry, preserving the retry action while keeping the adjacent network warning readable at 200% zoom.

| English             | Deutsch       | Español         | Русский       | 简体中文 |
| ------------------- | ------------- | --------------- | ------------- | -------- |
| proof (menu item)   | Nachweis      | sello           | штамп         | 存证     |
| notary (descriptor) | Zeitstempel   | sello de tiempo | штамп времени | 存证     |
| to seal             | versiegeln    | sellar          | запечатать    | 存证     |
| seal                | Siegel        | sello           | печать        | 存证     |
| fingerprint         | Fingerabdruck | huella          | отпечаток     | 指纹     |

MyQRLProof is a product name and stays unchanged. A seal puts the fingerprint (SHA-512 hash) of a file on the blockchain with the address and the date of the person who seals it. It proves that the file existed at that time. It says nothing about who made the file, and it replaces no notary. Other languages than English describe the service with the neutral word for a timestamp, because the title of a notary is protected by law in several countries. The word for the real profession appears only where the page says that it does not replace one. "Could not check" must never read like "not sealed". All times on this page are in UTC and say so.
