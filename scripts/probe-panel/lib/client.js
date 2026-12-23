// Browser entry, in the host module table's format (same wrapper threadharbor's
// lib/client.js uses). Registers one third-party main panel with a left-sidebar
// row and a trailing count, so the fork shell's panel row / More / pin paths have
// something to act on.
window.__ModuleLoader__.load({ id: 'probe-panel', factory: (require) => {
  var module = { exports: {} }
  var exports = module.exports
  var React = require('react')
  var h = React.createElement
  exports.inject = ['slots']
  exports.apply = function (ctx) {
    var disposers = []
    var keep = function (handle) { if (typeof handle === 'function') disposers.push(handle) }
    keep(ctx.slots.inject('main', function () { return ctx.slots.register({ name: 'main', key: 'probe-panel' }, function () {
      return h('div', { 'data-probe-panel': '' }, '验证面板的正文')
    }) }))
    keep(ctx.slots.inject('sidebar.panellist', function () { return ctx.slots.register({ name: 'sidebar.panellist', id: 'probe-panel', order: 60, label: '验证面板' }, function (props) {
      return h('svg', { 'data-probe-icon': '', width: props.size, height: props.size, 'data-active': String(props.active) })
    }) }))
    keep(ctx.slots.inject('sidebar.panellist.trailing', function () { return ctx.slots.register({ name: 'sidebar.panellist.trailing', id: 'probe-panel', order: 10 }, function () {
      return h('span', { 'data-probe-trailing': '' }, '3')
    }) }))
    ctx.effect(function () { return function () { for (var i = disposers.length - 1; i >= 0; i--) disposers[i]() } }, 'probe-panel: slots')
  }
  return module.exports
} })
