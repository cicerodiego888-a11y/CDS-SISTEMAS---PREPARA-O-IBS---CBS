# Release Certification Report — RC4.32.0

## Ambiente

- Versão: 1.0.3
- Commit: d04b7c9
- Build: 2026-11-25T18:24:58.225Z
- Hash app.asar: `d88fd44aeb87c36350689af9046a6fe78371a29d4801567643ff3165c98aaff3`
- Origem: instalador-desatualizado
- Data: 2026-12-02T10:45:13.492Z

## Resultados

✔ Inicialização do ERP
  - DB ok | pacote: instalador-desatualizado | asar: d88fd44aeb87…
✔ Login
  - user=rc4320_1796208312632 perfil=SUPER_ADMIN
✔ Cadastro de Produtos
  - CRUD ok | embalagem CX×12 | codigo=RC4320-1796208309375-P
✔ Compras
  - NF-e …00000064 | status=EM_REVISAO
✔ Financeiro
  - parser financeiro OK | parcela R$500 | registros financeiro=0
✔ Estoque
  - fiscal=6+3 | total=15 UN
✔ MIIP
  - MUC 10×12 → 120 UN (MULTIPLICADOR)
✔ Central Inteligente
  - documento 000064 processado
✔ NFC-e
  - homologação dest.xNome + módulo emissor presente
✔ NF-e
  - autorização cStat=100 | protocolo=123
✔ Relatórios
  - compras=1 fin=0 prod=0
✔ Performance
  - 4.1s | mem 31.1MB | sql=16

## Estatísticas

- Tempo total: 4.1s
- Memória máxima: 31.1 MB
- CPU user: 1579 ms
- Testes/etapas: 12
- Exceções: 0
- Consultas SQL: 16
- Cobertura funcional: 100%

## Status da Release

**APROVADA**
