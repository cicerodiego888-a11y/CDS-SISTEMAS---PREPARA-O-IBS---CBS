# Release Certification Report — RC4.32.0

## Ambiente

- Versão: 1.0.3
- Commit: dedb2f0
- Build: 2026-12-02T10:45:14.061Z
- Hash app.asar: `461b00358a2224aef96d9c915b7b6adf5dd14f2b93cffbd8d04fc5cd96376a06`
- Origem: fonte
- Data: 2026-12-12T00:57:51.172Z

## Resultados

✔ Inicialização do ERP
  - DB ok | pacote: fonte | asar: N/A…
✔ Login
  - user=rc4320_1797037055692 perfil=SUPER_ADMIN
✔ Cadastro de Produtos
  - CRUD ok | embalagem CX×12 | codigo=RC4320-1797036998398-P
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
  - compras=0 fin=0 prod=4
✔ Performance
  - 72.6s | mem 25.7MB | sql=16

## Estatísticas

- Tempo total: 72.8s
- Memória máxima: 25.7 MB
- CPU user: 2266 ms
- Testes/etapas: 12
- Exceções: 0
- Consultas SQL: 16
- Cobertura funcional: 100%

## Status da Release

**APROVADA**
