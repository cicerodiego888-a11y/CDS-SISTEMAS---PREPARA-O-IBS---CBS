'use strict';

/**
 * CDS TEF Terminal Allocator (MRT-04)
 */

const contracts = require('./contracts');
const {
  TerminalAllocator,
  criarTerminalAllocator,
  obterTerminalAllocator,
  obterTerminalAllocatorExistente,
  resetTerminalAllocatorParaTestes
} = require('./TerminalAllocator');

module.exports = {
  ...contracts,
  TerminalAllocator,
  criarTerminalAllocator,
  obterTerminalAllocator,
  obterTerminalAllocatorExistente,
  resetTerminalAllocatorParaTestes
};
