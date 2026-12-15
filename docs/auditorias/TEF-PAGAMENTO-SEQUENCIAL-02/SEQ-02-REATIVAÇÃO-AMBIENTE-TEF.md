# CDS Sistemas — reanálise do ambiente TEF

## Parecer

**AMBIENTE CORRETO, MAS CHAVE AINDA INDISPONÍVEL**

O banco efetivo e o perfil agora foram confirmados, mas o safeStorage não recupera o ciphertext existente.

## Ambiente efetivo

- Executáveis Electron observados:
  `F:\CDS-SISTEMAS PASTELARIA\node_modules\electron\dist\electron.exe`
- Banco efetivo do processo:
  `C:\ProgramData\MercantilFiscal\dados\mercadao.db`
- Banco histórico diferente:
  `C:\ProgramData\MercantilFiscal\dados-bc stire novo\mercadao.db`
- Perfil Electron:
  `cds-sistemas-pdv`
- UserData:
  `C:\Users\User\AppData\Roaming\cds-sistemas-pdv`
- Usuário/SID:
  `DESKTOP-0S2VI75\User`
  `S-1-5-21-1826395908-3051810566-3851380758-1000`

## Store e perfil

- Store oficial:
  `C:\ProgramData\MercantilFiscal\dados\.tef-signing-key.v1`
- Store histórico:
  `C:\ProgramData\MercantilFiscal\dados-bc stire novo\.tef-signing-key.v1`
- Ambos têm 205 bytes.
- Ambos possuem o mesmo SHA256:
  `f7565c7feae1254238c8b78fcc2c45656e1b5d122dd1df1badf16b3a1f8b6060`
- Ciphertext em ambos:
  `1b3755fe8dbf7ebca282f4b25804b1c049654539adfbb8eed962edf750b180f9`
- Algoritmo: `electron-safeStorage`
- Versão: `1`

O marker do perfil PDV coincide com o `Local State` efetivo:

- esperado: `FAA78D7C3C84E6D3B23F5423D4F10C427AE86095CF24C611DFB9D0F51D65B8A2`
- disponível: igual

## Probe de safeStorage

Os probes no perfil padrão e no perfil PDV retornaram `TEF_CHAVE_DESCRIPTOGRAFIA_FALHOU` para os dois Stores.

Resultado:

- `safeStorage.isEncryptionAvailable=true`
- Store encontrado
- Store válido no formato
- Fingerprint não recuperado
- Nenhum rewrap
- Nenhuma chave gerada

## Venda 91 / TEF 48 no banco efetivo

- Venda 91 existe.
- Status: `aguardando_pagamento`.
- Status pagamento: `aguardando_pagamento`.
- Total: R$ 25,00.
- TEF 48 vinculado à venda.
- Status TEF: `aprovado`.
- Valor: R$ 12,00.
- NSU: `3282`.
- Autorização: `211139`.
- Adquirente: `Userede`.
- Chave canônica: `pdv-op-5450abc4-33df-403b-9980-e863c8185d23`.
- `venda_pagamentos`: 0 linhas.
- `venda_recebimentos`: 0 linhas.
- Saldo residual: R$ 13,00.

## Limites preservados

Não houve alteração no banco.

Não houve alteração no Store.

Não houve geração ou rewrap de chave.

Não houve consumo de permit.

Não houve nova cobrança.

Não houve cancelamento, estorno, estoque ou NFC-e.

Não houve NativeHost/DLL.

## Próximo passo seguro

Confirmar o usuário Windows/instalação que criou o ciphertext ou fornecer a chave legítima de 64 hex com fingerprint histórico `1c6d56245ac4e501`.

Somente após fingerprint recuperado e releitura no mesmo perfil deve-se retomar a conciliação da venda 91.
