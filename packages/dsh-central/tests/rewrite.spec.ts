/**
 * §5.7 path parsing and rewriting, with no network.
 *
 * These are the pure functions the forwarding layer composes. The cases mirror the
 * four rewrite kinds the design names (HTML, CSS, JS, `Location`) plus the routing
 * decisions that must happen before any byte is forwarded: the `/h/<id>` split, the
 * query string, and the `..` refusal.
 */

import { describe, expect, it } from 'vitest'
import {
  forwardClientScript,
  nodePagePath,
  parseForwardRequest,
  rewriteBody,
  rewriteCss,
  rewriteHtml,
  rewriteJs,
  rewriteKind,
  rewriteLocation,
} from '../src/rewrite.ts'

describe('parseForwardRequest', () => {
  it('把 /h/<id>/ 剩余路径与查询串分开', () => {
    expect(parseForwardRequest('/h/mini/')).toEqual({ ok: true, nodeId: 'mini', upstreamPath: '/', search: '' })
    expect(parseForwardRequest('/h/mini/api/remote.mux?since=3')).toEqual({
      ok: true,
      nodeId: 'mini',
      upstreamPath: '/api/remote.mux',
      search: '?since=3',
    })
    expect(parseForwardRequest('/h/mini/assets/app.js?v=1')).toEqual({
      ok: true,
      nodeId: 'mini',
      upstreamPath: '/assets/app.js',
      search: '?v=1',
    })
  })

  it('没有前缀或没有 id 返回 404', () => {
    expect(parseForwardRequest('/threadharbor/gateway/mini/')).toMatchObject({ ok: false, status: 404 })
    expect(parseForwardRequest('/h/')).toMatchObject({ ok: false, status: 404 })
    expect(parseForwardRequest('/h')).toMatchObject({ ok: false, status: 404 })
  })

  it('跳出前缀的 .. 段返回 400，编码过的也算', () => {
    expect(parseForwardRequest('/h/mini/../other')).toMatchObject({ ok: false, status: 400 })
    expect(parseForwardRequest('/h/mini/%2e%2e/other')).toMatchObject({ ok: false, status: 400 })
    expect(parseForwardRequest('/h/mini/a/./b')).toMatchObject({ ok: false, status: 400 })
    expect(parseForwardRequest('/h/mini/%5c..%5cother')).toMatchObject({ ok: false, status: 400 })
  })

  it('不合法的百分号编码返回 400', () => {
    expect(parseForwardRequest('/h/mini/%zz')).toMatchObject({ ok: false, status: 400 })
  })

  it('转发路径保留原编码，不把 %20 解成空格；编码过的斜杠仍算路径混淆', () => {
    expect(parseForwardRequest('/h/mini/a%20b')).toMatchObject({
      ok: true,
      nodeId: 'mini',
      upstreamPath: '/a%20b',
    })
    expect(parseForwardRequest('/h/mini/c%2Fd')).toMatchObject({ ok: false, status: 400 })
  })
})

describe('rewriteKind', () => {
  it('只认 HTML/CSS/JS 三类文本', () => {
    expect(rewriteKind('text/html; charset=utf-8')).toBe('html')
    expect(rewriteKind('application/xhtml+xml')).toBe('html')
    expect(rewriteKind('text/css')).toBe('css')
    expect(rewriteKind('text/javascript')).toBe('js')
    expect(rewriteKind('application/javascript')).toBe('js')
    expect(rewriteKind('image/png')).toBeUndefined()
    expect(rewriteKind(undefined)).toBeUndefined()
  })
})

describe('rewriteHtml', () => {
  it('根绝对路径加上 /h/<id> 前缀，base 在第一个 head 里且先于资源', () => {
    const html = rewriteHtml(
      '<html><head><script src="/assets/app.js"></script><link href="/style.css"></head><body><img src="/logo.png"></body></html>',
      'mini',
    )
    expect(html).toContain('<base href="/h/mini/">')
    expect(html.indexOf('<base href="/h/mini/">')).toBeLessThan(html.indexOf('src="/h/mini/assets/app.js"'))
    expect(html).toContain('href="/h/mini/style.css"')
    expect(html).toContain('src="/h/mini/logo.png"')
    expect(html).not.toContain('src="/assets/app.js"')
  })

  it('不改协议相对地址，去掉 manifest，注入脚本可解析且不会闭合 script', () => {
    const html = rewriteHtml(
      '<html><head><link rel="manifest" href="./manifest.webmanifest"></head><body><img src="//cdn.example/x.png"></body></html>',
      'mini</script>',
    )
    expect(html).not.toContain('manifest.webmanifest')
    expect(html).toContain('src="//cdn.example/x.png"')
    const script = forwardClientScript('mini</script>')
    expect(script).not.toContain('</script')
    expect(script).toContain('mini\\u003c/script\\u003e')
    expect(() => { new Function(script) }).not.toThrow()
  })

  it('没有 head 和 html 时也给出可用的文档头', () => {
    const html = rewriteHtml('<p>hi</p>', 'mini')
    expect(html).toContain('<!DOCTYPE html><head><base href="/h/mini/">')
    expect(html).toContain('<p>hi</p>')
  })
})

describe('rewriteCss', () => {
  it('url(/) 与 url("/") 加前缀，data: 与外链不动', () => {
    const css = 'a{background:url(/img/a.png)}b{background:url("/img/b.png")}c{background:url(data:image/png;base64,AA)}d{background:url(//cdn.example/x.png)}'
    const out = rewriteCss(css, 'mini')
    expect(out).toContain('url(/h/mini/img/a.png)')
    expect(out).toContain('url("/h/mini/img/b.png")')
    expect(out).toContain('url(data:image/png;base64,AA)')
    expect(out).toContain('url(//cdn.example/x.png)')
  })
})

describe('rewriteJs', () => {
  it('/assets/ 加前缀，uiWorkspace 的读法保留原值', () => {
    const js = 'ctx.get("uiWorkspace");ctx.uiWorkspace.openSession(id);import("/assets/app.js")'
    const out = rewriteJs(js, 'mini')
    expect(out).toContain('(window.__thUiWorkspace=ctx.get("uiWorkspace"))')
    expect(out).toContain('(window.__thUiWorkspace=ctx.uiWorkspace).openSession(id)')
    expect(out).toContain('/h/mini/assets/app.js')
  })
})

describe('rewriteLocation', () => {
  const origins = ['http://127.0.0.1:19001', 'https://center.example.com']

  it('根绝对地址加前缀', () => {
    expect(rewriteLocation('/login', origins, 'mini')).toBe('/h/mini/login')
    expect(rewriteLocation('/a?b=1#c', origins, 'mini')).toBe('/h/mini/a?b=1#c')
  })

  it('指回节点端口或中心域名的绝对地址改成前缀，第三方的不动', () => {
    expect(rewriteLocation('http://127.0.0.1:19001/login?x=1', origins, 'mini')).toBe('/h/mini/login?x=1')
    expect(rewriteLocation('https://center.example.com/a', origins, 'mini')).toBe('/h/mini/a')
    expect(rewriteLocation('https://accounts.example.com/oauth', origins, 'mini')).toBe('https://accounts.example.com/oauth')
    expect(rewriteLocation('//cdn.example.com/a', origins, 'mini')).toBe('//cdn.example.com/a')
  })
})

describe('rewriteBody 与页面路径', () => {
  it('按 kind 分派，页面路径带尾斜杠', () => {
    expect(nodePagePath('mini')).toBe('/h/mini/')
    expect(rewriteBody('css', 'a{background:url(/x)}', 'mini')).toContain('/h/mini/x')
    expect(rewriteBody('js', '"/assets/x.js"', 'mini')).toContain('/h/mini/assets/x.js')
    expect(rewriteBody('html', '<img src="/x">', 'mini')).toContain('/h/mini/x')
  })
})
