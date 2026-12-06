/**
 * Registros em memória da integração entre MIIP e ERP.
 *
 * @class MiipIntegracaoLogService
 * @module motores/miip/logs/MiipIntegracaoLogService
 */
const { mapearItemCompraParaIdentificavel } = require('../utils/mapearItemCompra');

function clonarValor(valor, referencias = new WeakMap()) {
  if (valor === null || typeof valor !== 'object') return valor;
  if (referencias.has(valor)) return referencias.get(valor);
  if (valor instanceof Date) return new Date(valor.getTime());
  if (valor instanceof Map) {
    const copia = new Map();
    referencias.set(valor, copia);
    valor.forEach((item, chave) => copia.set(clonarValor(chave, referencias), clonarValor(item, referencias)));
    return copia;
  }
  if (valor instanceof Set) {
    const copia = new Set();
    referencias.set(valor, copia);
    valor.forEach((item) => copia.add(clonarValor(item, referencias)));
    return copia;
  }

  const copia = Array.isArray(valor) ? [] : Object.create(Object.getPrototypeOf(valor));
  referencias.set(valor, copia);
  for (const chave of Reflect.ownKeys(valor)) {
    if (Array.isArray(valor) && chave === 'length') continue;
    const descritor = Object.getOwnPropertyDescriptor(valor, chave);
    if ('value' in descritor) descritor.value = clonarValor(descritor.value, referencias);
    Object.defineProperty(copia, chave, descritor);
  }
  if (Array.isArray(valor)) copia.length = valor.length;
  return copia;
}

class MiipIntegracaoLogService {
  constructor() {
    this._registros = [];
  }

  /**
   * @param {Object} dados
   * @returns {Object}
   */
  registrar(dados = {}) {
    if (dados === null || typeof dados !== 'object' || Array.isArray(dados)) {
      throw new TypeError('Os dados do log de integração MIIP devem ser um objeto');
    }

    const registro = clonarValor(dados);
    const item = registro.item;
    if (item !== null && typeof item === 'object' && !Array.isArray(item)) {
      const itemNormalizado = mapearItemCompraParaIdentificavel(item).toJSON();
      for (const [campo, valor] of Object.entries(itemNormalizado)) {
        if (valor !== null && valor !== '') {
          registro.item[campo] = clonarValor(valor);
        }
      }
    }

    this._registros.push(registro);
    return clonarValor(registro);
  }

  /**
   * @param {Object} [filtros]
   * @returns {Object[]}
   */
  listar(filtros = {}) {
    if (filtros === null || typeof filtros !== 'object' || Array.isArray(filtros)) {
      throw new TypeError('Os filtros do log de integração MIIP devem ser um objeto');
    }

    const criterios = Object.entries(filtros);
    return this._registros
      .filter((registro) => criterios.every(([campo, valor]) => registro[campo] === valor))
      .map((registro) => clonarValor(registro));
  }

  /**
   * @returns {void}
   */
  reiniciar() {
    this._registros = [];
  }
}

const instanciaPadrao = new MiipIntegracaoLogService();

// MiipService usa o require direto; os testes instanciam a classe nomeada.
Object.defineProperty(instanciaPadrao, 'MiipIntegracaoLogService', {
  value: MiipIntegracaoLogService
});

module.exports = instanciaPadrao;
