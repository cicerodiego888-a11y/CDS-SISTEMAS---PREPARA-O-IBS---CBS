# Chave TEF — diagnóstico de recuperação

## Veredito

**BLOQUEIO CRIPTOGRÁFICO IRRECUPERÁVEL NESTE CONTEXTO**

Não foi possível descriptografar o ciphertext. Não foi gerada chave nova, não houve rewrap, não houve alteração dos stores e não foi iniciado NativeHost/DLL.

## Estado confirmado

- Usuário Windows atual: `DESKTOP-0S2VI75\User`
- SID: `S-1-5-21-1826395908-3051810566-3851380758-1000`
- Sessão: Console
- Perfil PDV: `C:\Users\User\AppData\Roaming\cds-sistemas-pdv`
- `Local State` do perfil atual corresponde ao fingerprint registrado no contexto:
  - esperado: `FAA78D7C3C84E6D3B23F5423D4F10C427AE86095CF24C611DFB9D0F51D65B8A2`
  - disponível: igual
- `safeStorage.isEncryptionAvailable`: verdadeiro
- Store oficial: `C:\ProgramData\MercantilFiscal\dados\.tef-signing-key.v1`
- Store histórico: `C:\ProgramData\MercantilFiscal\dados-bc stire novo\.tef-signing-key.v1`
- Ambos existem, são válidos no formato JSON, têm 205 bytes e o mesmo SHA256:
  `f7565c7feae1254238c8b78fcc2c45656e1b5d122dd1df1badf16b3a1f8b6060`
- Algoritmo: `electron-safeStorage`
- Versão: `1`
- Ciphertext: 95 bytes, em ambos.

## Probes executados

Probe no perfil padrão Electron:

- store histórico: `TEF_CHAVE_DESCRIPTOGRAFIA_FALHOU`
- store oficial: `TEF_CHAVE_DESCRIPTOGRAFIA_FALHOU`
- nenhum fingerprint secreto recuperado

Probe no perfil explícito do PDV:

- store histórico: `TEF_CHAVE_DESCRIPTOGRAFIA_FALHOU`
- store oficial: `TEF_CHAVE_DESCRIPTOGRAFIA_FALHOU`
- nenhum fingerprint secreto recuperado

## Causa provável

O ciphertext foi protegido por uma sessão DPAPI/OSCrypt diferente daquela disponível no usuário atual.

Evidências favoráveis:

- o formato do Store está íntegro;
- o `Local State` esperado corresponde ao disponível;
- `safeStorage` está disponível;
- o mesmo Store foi encontrado em dois diretórios;
- ambos falham no mesmo erro de decriptação.

O diagnóstico não indica corrupção JSON ou ausência de arquivo. Indica falha de contexto criptográfico.

Há ainda uma divergência de instalação:

- processos Electron observados estão em `F:\CDS-SISTEMAS PASTELARIA\...`;
- código auditado está em `E:\PROJETOS CDS\CDS-SISTEMAS-OFICIAL-IBS E CBS - TEF\...`.

Isso não foi usado como prova isolada, mas reforça a necessidade de confirmar qual instalação/perfil originou o ciphertext.

## Origem histórica

Evidências anteriores já registram:

- conta histórica `cicer` ausente no Windows atual;
- Local State sealed sem DPAPI de `cicer`;
- nenhum arquivo 64-hex com fingerprint histórico;
- candidatos `mbc-secret-store.key` com fingerprints diferentes;
- stores históricos substituídos/alterados antes desta análise.

## Material necessário para recuperação segura

Uma das seguintes origens legítimas:

1. `TEF_ENCRYPTION_KEY` original de 64 caracteres hexadecimais, com fingerprint `1c6d56245ac4e501`; ou
2. login/restauração do usuário Windows histórico cujo DPAPI pode abrir os stores existentes.

Não usar outra chave e não inventar ciphertext.

## Procedimento seguro aguardando autorização

1. Confirmar o perfil Electron e instalação que criaram o ciphertext.
2. Confirmar usuário Windows e SID titular do DPAPI.
3. Executar somente o probe read-only no contexto original.
4. Validar fingerprint antes de qualquer rewrap.
5. Fazer backup dos stores existentes.
6. Executar rewrap somente após autorização explícita.
7. Após rewrap, executar teste de releitura no mesmo perfil.
8. Retomar startup sem pagamento.
9. Só então executar pré-validação e conciliação da venda 91.

## Restrições preservadas

- Nenhuma chave foi gerada.
- Nenhum ciphertext foi substituído.
- Nenhum Store foi apagado ou alterado.
- Nenhum banco foi alterado.
- Nenhum migration foi executada.
- Nenhum NativeHost/DLL foi iniciado.
- Nenhum pagamento, estorno ou conciliação foi executado.
- Nenhuma venda foi modificada.
