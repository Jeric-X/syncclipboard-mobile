// 仅供开发时离线导出小组件图稿。使用已启动的 iOS 模拟器，传入其 UDID。
// 原图使用 iOS 18.5 和 libwebp 1.6.0，系统字体或编码器版本变化可能影响输出。
// 从仓库根目录执行，先在临时目录核对图片，再复制到 src/widgets/assets/QuickWidgetArt。
// out=$(mktemp -d)
// xcrun --sdk iphonesimulator swiftc -target "$(uname -m)-apple-ios18.0-simulator" -sdk "$(xcrun --sdk iphonesimulator --show-sdk-path)" tools/WidgetArtwork.swift -o "$out/render"
// xcrun simctl spawn "$UDID" "$out/render" "$out"
// for f in "$out"/*.png; do cwebp -m 6 -q 90 "$f" -o "${f%.png}.webp"; done

import UIKit

typealias F = CGFloat
typealias R = CGRect
typealias P = CGPoint
typealias C = UIColor
typealias Path = UIBezierPath
var ctx: CGContext { UIGraphicsGetCurrentContext()! }
func c(_ n: Int, _ alpha: F = 1) -> C {
  C(red: F(n >> 16) / 255, green: F((n >> 8) & 255) / 255, blue: F(n & 255) / 255, alpha: alpha)
}
func box(_ x: F, _ y: F, _ w: F, _ h: F, _ r: F = 0) -> Path {
  Path(roundedRect: R(x: x, y: y, width: w, height: h), cornerRadius: r)
}
func dot(_ x: F, _ y: F, _ r: F) -> Path {
  Path(ovalIn: R(x: x - r, y: y - r, width: r * 2, height: r * 2))
}
func fill(_ path: Path, _ color: C) {
  color.setFill()
  path.fill()
}
func line(_ path: Path, _ color: C, _ width: F = 1) {
  color.setStroke()
  path.lineWidth = width
  path.lineCapStyle = .round
  path.lineJoinStyle = .round
  path.stroke()
}
func at(_ x: F = 0, _ y: F = 0, _ scale: F = 1, _ run: () -> Void) {
  ctx.saveGState()
  ctx.translateBy(x: x, y: y)
  ctx.scaleBy(x: scale, y: scale)
  run()
  ctx.restoreGState()
}
func shadow(_ tint: C, _ radius: F, _ y: F, _ body: () -> Void) {
  at {
    ctx.setShadow(offset: CGSize(width: 0, height: y), blur: radius, color: tint.cgColor)
    body()
  }
}
func grad(_ path: Path, _ colors: [Int], _ di: F = 0) {
  at {
    path.addClip()
    let b = path.bounds
    let g = CGGradient(
      colorsSpace: CGColorSpaceCreateDeviceRGB(), colors: colors.map { c($0).cgColor } as CFArray,
      locations: nil)!
    ctx.drawLinearGradient(
      g, start: P(x: b.minX, y: b.minY), end: P(x: b.minX + b.width * di, y: b.maxY),
      options: [.drawsAfterEndLocation, .drawsBeforeStartLocation])
  }
}
func glow(_ x: F, _ y: F, _ r: F, _ tint: C) {
  let g = CGGradient(
    colorsSpace: CGColorSpaceCreateDeviceRGB(),
    colors: [tint.cgColor, tint.withAlphaComponent(0).cgColor] as CFArray, locations: nil)!
  ctx.drawRadialGradient(
    g, startCenter: P(x: x, y: y), startRadius: 0, endCenter: P(x: x, y: y), endRadius: r,
    options: [])
}
func txt(
  _ s: String, _ x: F, _ y: F, _ size: F, _ color: C, _ weight: UIFont.Weight = .semibold,
  _ align: F = 0, _ mono: Bool = false, _ spacing: F = 0
) {
  let f =
    mono
    ? UIFont.monospacedSystemFont(ofSize: size, weight: weight)
    : UIFont.systemFont(ofSize: size, weight: weight)
  let action = s == "Upload" || s == "Download"
  let measured = (s as NSString).size(withAttributes: [.font: f]).width
  // 英文按钮按文字锚点给图标预留空间，居中标题可使用完整宽度。
  let availableWidth: F
  if x == 0 {
    availableWidth = 90
  } else if x < 10 {
    availableWidth = 60
  } else {
    availableWidth = x > 25 ? 61 : 62
  }
  let fit = action ? min(1, availableWidth / measured) : 1
  let a = NSAttributedString(
    string: s,
    attributes: [
      .font: f.withSize(size * fit), .foregroundColor: color, .kern: action ? 0 : spacing,
    ])
  a.draw(at: P(x: x - align * a.size().width, y: y - a.size().height / 2))
}
func curve(_ pts: [F]) -> Path {
  let p = Path()
  p.move(to: P(x: pts[0], y: pts[1]))
  for i in stride(from: 2, to: pts.count, by: 6) {
    p.addCurve(
      to: P(x: pts[i + 4], y: pts[i + 5]), controlPoint1: P(x: pts[i], y: pts[i + 1]),
      controlPoint2: P(x: pts[i + 2], y: pts[i + 3]))
  }
  return p
}
func arrow(_ x: F, _ y: F, _ scale: F, _ up: Bool, _ tint: C, _ thick: F = 4.2) {
  at(x, y, scale) {
    if !up { ctx.rotate(by: .pi) }
    let p = Path()
    p.move(to: P(x: -12, y: -2))
    p.addLine(to: P(x: 0, y: -14))
    p.addLine(to: P(x: 12, y: -2))
    p.move(to: P(x: 0, y: -13))
    p.addLine(to: P(x: 0, y: 14))
    line(p, tint, thick)
  }
}
var english = false
func title(_ up: Bool) -> String { english ? (up ? "Upload" : "Download") : (up ? "上传" : "下载") }
func keycaps(_ w: F, _ h: F, _ duo: Bool, _ upload: Bool, _ mini: Bool) {
  let s: F = mini ? 0.49 : 1
  let edges = 10 * s
  let base = box(0, 0, w, h, 24 * s)
  grad(base, [0xFAF8EF, 0xCDCAC2, 0xA29E94])
  grad(box(s, s, w - 2 * s, h - 6 * s, 23 * s), [0xF4F3EC, 0xDAD7CC])
  line(box(s, s, w - 2 * s, h - 6 * s, 23 * s), c(0xffffff, 0.8), s)
  let n = duo ? 2 : 1
  let gap: F = duo ? 19 * s : 0
  let kw = (w - edges * 2 - gap) / F(n)
  let kh = h - edges * 2 - 4 * s
  if duo {
    for i in -5...5 {
      let y = h / 2 + F(i) * 8 * s - 2 * s
      fill(box(w / 2 - 4 * s, y, 8 * s, 3 * s, 1.5 * s), c(0xffffff, 0.85))
      fill(box(w / 2 - 4 * s, y - s, 8 * s, 3 * s, 1.5 * s), c(0x837f78))
      fill(box(w / 2 - 4 * s, y - s, 8 * s, 1.4 * s, s), c(0x544F48))
    }
  }
  for i in 0..<n {
    let up = duo ? i == 0 : upload
    at(edges + F(i) * (kw + gap), edges) {
      shadow(c(0x211a11, 0.32), 3 * s, 2 * s) {
        fill(box(-s, -s, kw + 2 * s, kh + 3 * s, 18 * s), c(0x272523))
      }
      grad(
        box(s, s, kw - 2 * s, kh - 2 * s, 17 * s),
        up ? [0xFFAF68, 0xD95720, 0xAC3107] : [0x72736F, 0x474949, 0x272828])
      let face = box(4 * s, 2 * s, kw - 8 * s, kh - 14 * s, 15 * s)
      grad(face, up ? [0xFF8C42, 0xFF621F, 0xFC7833] : [0x606360, 0x484A4B, 0x555657], 0.42)
      line(face, c(0xFFFFFF, up ? 0.36 : 0.21), 1.2 * s)
      line(box(6 * s, 4 * s, kw - 12 * s, kh - 18 * s, 13 * s), c(0x171209, 0.045), s)
      let ink = c(0xfff9ed)
      if !mini {
        txt(
          up ? "SC  /  01" : "SC  /  02", 17, 18, 9.5, ink.withAlphaComponent(0.88), .bold, 0, true,
          0.45)
        fill(box(kw - 36, 15, 18, 6, 3), c(0x181512, 0.5))
        shadow(c(up ? 0xffec9a : 0x9effec), 4, 0) {
          fill(box(kw - 34, 16.5, 14, 3, 1.5), c(up ? 0xfffac5 : 0xB7F7DC))
        }
      }
      let cy = kh * (mini ? 0.32 : 0.42)
      arrow(kw / 2, cy + 1.8 * s, 1.42 * s, up, c(0x291802, 0.28), 5.6)
      arrow(kw / 2, cy, 1.42 * s, up, ink, 5.6)
      txt(
        title(up), kw / 2, kh * (mini ? 0.698 : 0.747), mini ? 11 : 17, ink, .bold, 0.5, false,
        1 * s)
    }
  }
}
func noise(_ i: Int) -> F {
  let v = sin(F(i) * 42.1256) * 12447.312
  return v - floor(v)
}
func landscape(_ w: F, _ h: F, _ duo: Bool, _ upload: Bool, _ mini: Bool) {
  let s = h / 164
  let b = w / s
  at(0, 0, s) {
    let morning = upload || duo
    grad(
      box(0, 0, b, 164),
      morning
        ? [0x568EAB, 0xADD2C6, 0xFFE4A0, 0xFFA674, 0xC66A51]
        : [0x373660, 0x8079A8, 0xF4A990, 0xE2ABA4, 0x786D8C])
    let sunX = b * (duo ? 0.52 : 0.74)
    glow(sunX, 59, 85, c(0xFFF1A0, 0.42))
    fill(dot(sunX, 59, 23), c(0xFFF3C6))
    for i in 0..<25 {
      let x = noise(i + 21) * b
      let y = noise(i + 17) * 55 + 19
      fill(box(x - 10, y, noise(i) * 68 + 10, noise(i + 43) * 2 + 0.3, 1), c(0xfff6e5, 0.29))
    }
    for i in 0..<3 {
      let x = sunX - 35 - F(i) * 12
      let y = 29 + F([0, -6, 5][i])
      at(x, y, 1 - F(i) * 0.14) {
        line(curve([-6, -2, -2, -2, 0, 0, 0, 1, 0, -1, 3, -4, 6, -4]), c(0x263F4A), 1.3)
      }
    }
    let palettes =
      morning
      ? [0xAF9380, 0x678984, 0x34737A, 0x1E505E, 0x103341]
      : [0xae7d8b, 0x815E7B, 0x604B70, 0x403E64, 0x26264C]
    for layer in 0...4 {
      if layer == 2 {
        grad(
          box(0, 89, b, 75),
          morning ? [0xFBDF9D, 0x80C2AE, 0x154E67] : [0xFEDDAD, 0xBE8C9E, 0x504E82])
        for i in 0..<150 {
          let y = noise(i) * 70
          let x = sunX + (noise(i + 178) - 0.5) * (y * 0.65 + 23)
          fill(box(x, y + 89, noise(i + 4) * 12, 1, 0.5), c(0xffefbb, noise(i) * 0.87))
        }
      }
      let k = F(layer)
      let p = Path()
      p.move(to: P(x: -1, y: 166))
      for i in 0...Int(b) + 1 {
        let x = F(i)
        let n = x / b
        let distance = abs(n - 0.53) * 2
        var y = 84 + k * 16 - distance * (24 + k * 4)
        y += sin(x * 0.041 + k * 3.54) * 9 + cos(x * 0.092 + k * 6.45) * 3
        y += sin(x * 0.28 + k) * 1.4 + noise(i + layer) * 1.4
        if layer >= 2 {
          y += max(0, 1 - distance * 2.55) * F(22 + layer * 4)
          if layer == 4 && noise(i) > 0.65 {
            let size = noise(i + 25) * 14 + 5
            let tree = Path()
            tree.move(to: P(x: x - 3, y: y + 3))
            tree.addLine(to: P(x: x, y: y - size))
            tree.addLine(to: P(x: x + 3, y: y + 3))
            fill(tree, c(palettes[layer]))
          }
        } else {
          y = min(y, 88)
        }
        p.addLine(to: P(x: x, y: y))
      }
      p.addLine(to: P(x: b + 1, y: 166))
      p.close()
      fill(p, c(palettes[layer]))
    }
    for i in 0..<4200 {
      fill(
        dot(noise(i + 90) * b, noise(i + 999) * 164, 0.43),
        c(i % 2 == 0 ? 0xffffff : 0x262222, 0.13))
    }
    for i in 0..<(duo ? 2 : 1) {
      let up = duo ? i == 0 : upload
      let x = duo && !up ? b - 20 : 20
      let center: F
      if mini {
        let position: F = up ? 0.24 : 0.76
        center = duo ? b * position : b / 2
      } else {
        center = x + (duo && !up ? -40 : 40)
      }
      let bw: F = mini ? 110 : 89
      let bh: F = mini ? 42 : 37
      shadow(c(0x0C2331, 0.18), 7, 2) {
        fill(box(center - bw / 2, 136 - bh / 2, bw, bh, bh / 2), c(0xfff9e7, 0.96))
      }
      arrow(center - bw * (english ? 0.35 : 0.24), 136, mini ? 0.67 : 0.53, up, c(0x183B40), 4)
      txt(
        title(up), center + bw * 0.10, 136, english ? (mini ? 14 : 12) : (mini ? 21 : 15),
        c(0x12343B), .bold, 0.5)
    }
  }
}

func orbit(_ w: F, _ h: F, _ duo: Bool, _ upload: Bool, _ mini: Bool) {
  let s = h / 164
  let b = w / s
  at(0, 0, s) {
    grad(box(0, 0, b, 164), [0x0A0A16, 0x101124, 0x090918], 0.5)
    let f = c(upload || duo ? 0x9151ff : 0x398dff)
    let g = c(duo || !upload ? 0x3AFBE4 : 0xF084FF)
    glow(b * 0.22, 135, 119, f.withAlphaComponent(0.55))
    glow(b * 0.96, 69, 98, g.withAlphaComponent(0.42))
    for i in 0..<86 {
      fill(
        dot(b * noise(i), 164 * noise(i + 533), noise(i + 500) * 0.72 + 0.1),
        c(0xfefeff, noise(i + 500) * 0.66))
    }
    for i in 0...66 {
      let t = F(i) / 66
      let wave = curve([
        -10, 68 + 90 * t, b * 0.24, 260 - 78 * t, b * 0.53, -30 + 121 * t, b + 15, 98 + 69 * t,
      ])
      at {
        ctx.addPath(wave.cgPath)
        ctx.setLineWidth(i == 0 ? 1 : 0.48)
        ctx.replacePathWithStrokedPath()
        ctx.clip()
        let shades = [f, c(0xB6A1FF), g]
        let grad = CGGradient(
          colorsSpace: CGColorSpaceCreateDeviceRGB(),
          colors: shades.map { $0.withAlphaComponent(0.36 + abs(t - 0.5)).cgColor } as CFArray,
          locations: nil)!
        ctx.drawLinearGradient(grad, start: .zero, end: P(x: b, y: 0), options: [])
      }
    }
    for i in 0..<(duo ? 2 : 1) {
      let up = duo ? i == 0 : upload
      let x = duo ? (up ? b * 0.239 : b * 0.761) : b * 0.50
      let tint = up ? c(0xd3baff) : c(0x99FFF4)
      let cy: F = mini ? 60 : 62
      let r: F = mini ? 34 : 30
      glow(x, cy, 58, tint.withAlphaComponent(0.19))
      fill(dot(x, cy, r), c(0x10101C, 0.66))
      line(dot(x, cy, r), tint.withAlphaComponent(0.45), 0.9)
      for j in 0...47 {
        at(x, cy) {
          ctx.rotate(by: F(j) * .pi / 24)
          fill(
            box(-0.55, -r - 5, 1.1, j % 6 == 0 ? 3.6 : 1.7, 0.55),
            tint.withAlphaComponent(j % 6 == 0 ? 0.9 : 0.46))
        }
      }
      shadow(tint.withAlphaComponent(0.6), 7, 0) { arrow(x, cy, mini ? 1.25 : 1.0, up, tint, 3.6) }
      shadow(c(0x0a031b), 6, 1) {
        txt(
          title(up), x, mini || english ? 124 : 116, mini ? 24 : 17, .white, .semibold, 0.5, false,
          1.2)
      }
      if !mini && !english {
        txt(up ? "UPLOAD" : "DOWNLOAD", x, 137, 8.8, tint, .medium, 0.5, true, 1.6)
      }
    }
  }
}
func cats(_ w: F, _ h: F, _ duo: Bool, _ upload: Bool, _ mini: Bool) {
  let s = h / 164
  let b = w / s
  at(0, 0, s) {
    let ink = c(0x352929)
    let cream = c(0xFFF6DF)
    fill(box(0, 0, b, 164), c(0xFFE2A3))
    for i in 0...Int(b / 18) {
      for j in 0...9 {
        fill(dot(F(i * 18 + j % 2 * 9), F(j * 18), 1.4), c(0xfff6da, 0.76))
      }
    }
    for i in 0..<(duo ? 2 : 1) {
      let up = duo ? i == 0 : upload
      let x = duo ? (up ? b * 0.25 : b * 0.75) : b / 2
      at(x, 0) {
        let fur = up ? cream : ink
        let feature = up ? ink : cream
        let offset: F = up ? 5 : -5
        at(offset, 0) {
          let head = curve([
            -56, 123, -62, 99, -58, 87, -49, 74, -50, 30, -43, 26, -16, 52, -5, 48, 8, 48, 19, 52,
            45, 29, 50, 30, 49, 75, 59, 88, 61, 111, 54, 128, 24, 140, -32, 140, -56, 123,
          ])
          head.close()
          fill(head, fur)
          line(head, ink, 3.6)
          if up {
            at {
              head.addClip()
              fill(dot(-36, 45, 36), c(0xFF9846))
              fill(dot(4, 46, 21), c(0xFF9846))
              for j in -1...1 { fill(box(F(j * 8) - 2, 51, 4, j == 0 ? 12 : 8, 2), c(0xD76B35)) }
            }
            line(head, ink, 3.6)
          }
          for sign: F in [-1, 1] {
            at {
              ctx.scaleBy(x: sign, y: 1)
              fill(curve([30, 60, 42, 46, 45, 48, 43, 67, 39, 63, 34, 61, 30, 60]), c(0xff9087))
              fill(Path(ovalIn: R(x: 24, y: 93, width: 14, height: 7)), c(0xff9985, 0.9))
              if up {
                fill(dot(20, 84, 5.5), feature)
                fill(dot(18.8, 82, 1.7), cream)
              } else {
                line(curve([14, 86, 17, 81, 21, 80, 26, 86]), feature, 3.2)
              }
              line(curve([46, 91, 53, 89, 58, 88, 65, 89]), ink, 2.7)
              line(curve([45, 97, 52, 97, 58, 100, 63, 103]), ink, 2.7)
            }
          }
          line(curve([-9, 92, -9, 99, -1, 98, 0, 92, 1, 98, 9, 99, 9, 92]), feature, 2.5)
          fill(box(-3, 88, 6, 4, 2), c(0xF18177))
        }
        let width: F = mini ? 124 : 118
        let tag = box(-width / 2, 110, width, 41, 19)
        at(0, 3) { fill(tag, ink) }
        fill(tag, c(up ? 0xff835f : 0x7ED6BD))
        line(tag, ink, 3)
        txt(title(up), 0, 131, mini ? 21 : 17, ink, .heavy, 0.5, false, 1)
        for sign: F in [-1, 1] {
          at(36 * sign, 110) {
            fill(box(-11, -10, 22, 16, 8), fur)
            line(box(-11, -10, 22, 16, 8), ink, 2.6)
            line(curve([-3, 1, -4, 3, -3, 4, -3, 5]), feature, 1.5)
            line(curve([3, 1, 2, 3, 3, 4, 3, 5]), feature, 1.5)
          }
        }
        at(0, 25) {
          ctx.rotate(by: up ? -0.1 : 0.1)
          fill(box(-16, -12, 32, 26, 11), cream)
          line(box(-16, -12, 32, 26, 11), ink, 2.4)
          arrow(0, 1, 0.48, up, ink, 5.4)
        }
        for sign: F in [-1, 1] {
          at(sign * 62, sign * (up ? 12 : -12) + 31, sign == 1 ? 1 : 0.67) {
            let star = curve([
              0, -9, 1, -2, 2, -1, 7, 0, 2, 1, 1, 2, 0, 9, -1, 2, -2, 1, -7, 0, -2, -1, -1, -2, 0,
              -9,
            ])
            fill(star, c(0xFF886B))
            line(star, ink, 1.7)
          }
        }
      }
    }
  }
}
func poly(_ a: [F]) -> Path {
  let p = Path()
  p.move(to: P(x: a[0], y: a[1]))
  for i in stride(from: 2, to: a.count, by: 2) { p.addLine(to: P(x: a[i], y: a[i + 1])) }
  p.close()
  return p
}
func oval(_ x: F, _ y: F, _ rx: F, _ ry: F) -> Path {
  Path(ovalIn: R(x: x - rx, y: y - ry, width: 2 * rx, height: 2 * ry))
}
func rotate(_ angle: F, _ body: () -> Void) {
  at {
    ctx.rotate(by: angle)
    body()
  }
}
func arc(_ x: F, _ y: F, _ r: F, _ a: F, _ b: F) -> Path {
  Path(arcCenter: P(x: x, y: y), radius: r, startAngle: a, endAngle: b, clockwise: true)
}
func sparkle(_ x: F, _ y: F, _ s: F, _ ink: C) {
  at(x, y, s / 9) {
    fill(
      curve([
        0, -9, 1, -2, 2, -1, 8, 0, 2, 1, 1, 2, 0, 9, -1, 2, -2, 1, -8, 0, -2, -1, -1, -2, 0, -9,
      ]), ink)
  }
}
func flecks(_ w: F, _ count: Int = 4800, _ alpha: F = 0.1) {
  for i in 0..<count {
    fill(
      dot(noise(i + 9) * w, noise(i + 1425) * 164, noise(i + 302) * 0.42 + 0.14),
      c(i % 2 == 0 ? 0xffffff : 0x160F00, alpha))
  }
}
func each(_ b: F, _ duo: Bool, _ upload: Bool, _ draw: (Bool, F) -> Void) {
  for i in 0..<(duo ? 2 : 1) {
    at(duo ? (F(i) + 0.5) * b / 2 : b / 2, 0) { draw(duo ? i == 0 : upload, duo ? b / 2 : b) }
  }
}
func record(_ b: F, _ duo: Bool, _ upload: Bool, _ mini: Bool) {
  grad(box(0, 0, b, 164), [0xE5DAC5, 0xBBAD99])
  grad(box(2, 1, b - 4, 158, 21), [0xF8EED9, 0xE1D3BE], 0.6)
  line(box(4, 3, b - 8, 154, 20), c(0xffffff, 0.66))
  if duo {
    for j in 0..<12 { fill(box(b / 2 - 1.3, 19 + F(j * 9), 2.6, 5, 1), c(0x6c625b, 0.44)) }
  }
  each(b, duo, upload) { up, w in
    let accent = c(up ? 0xdc492b : 0x00837D)
    let ink = c(0x272225)
    at(-5, 65) {
      shadow(c(0x301d0c, 0.55), 4, 3) { fill(dot(0, 0, 56), ink) }
      for i in 0..<108 {
        let t = F(i) * 2 * F.pi / 108
        let v = Int(pow(abs(sin(2 * t + 0.6)), 7) * 38 + pow(abs(sin(t * 2 - 1.5)), 12) * 10)
        let p = arc(0, 0, 54, t, t + 0.066)
        p.addLine(to: .zero)
        fill(p, c(0x18191e + v * 0x010101))
      }
      for i in 0..<19 {
        line(
          dot(0, 0, 27 + F(i) * 1.52), c(0xcac8b4, i % 5 == 0 ? 0.24 : 0.09),
          i % 5 == 0 ? 0.75 : 0.48)
      }
      line(dot(0, 0, 54), c(0xffffff, 0.35), 0.5)
      fill(dot(0, 0, 25), accent)
      line(dot(0, 0, 22.6), c(0xfff3d2, 0.65), 0.7)
      arrow(0, 0, 1.00, up, c(0xfff9e3), 4.6)
    }
    at(w / 2 - 26, 24) {
      shadow(c(0x312615, 0.56), 2, 2) {
        fill(dot(0, 0, 11), ink)

        let stick = Path()
        stick.move(to: .zero)
        stick.addLine(to: P(x: 0, y: 44))
        stick.addLine(to: P(x: -10, y: 60))
        line(stick, ink, 6)
        line(stick, c(0xcacbc6), 4)
        line(stick, .white, 1)

        at(-11, 62) {
          rotate(0.6) {
            fill(box(-5, -8, 10, 18, 2), ink)
            fill(box(-4, 3, 8, 6, 1), accent)
          }
        }
        grad(dot(0, 0, 8), [0xFFFFFF, 0x877D71], 0.4)
        fill(dot(0, 0, 2), ink)
      }
    }
    fill(dot(-w / 2 + 21, mini ? 23 : 21, 4.3), ink)
    fill(dot(-w / 2 + 21, mini ? 23 : 21, 2.8), accent)
    txt(title(up), -4, 138, english ? 11 : (mini ? 22 : 16), ink, .heavy, 0.5, false, 1)
    for j in 0...2 {
      for sign: F in [-1, 1] {
        fill(box(-6 + sign * F(33 + j * 5), 135 - F(j) * 1.6, 2.8, 5 + F(j) * 3.2, 1.4), accent)
      }
    }
  }
}
func pixel(_ b: F, _ duo: Bool, _ upload: Bool, _ mini: Bool) {
  grad(box(0, 0, b, 164), [0x201544, 0x533d9c, 0xca78b2, 0xF7A178])
  let ink = c(0x221539)
  let gold = c(0xffd85f)
  for i in 1...72 {
    let x = F(Int(noise(i + 44) * b / 2) * 2)
    let y = F(Int(noise(i) * 48) * 2)
    fill(box(x, y, 2, 2), c(0xffefa5, 0.86))
    if i % 9 == 0 {
      fill(box(x - 2, y, 6, 2), gold)
      fill(box(x, y - 2, 2, 6), gold)
    }
  }
  for i in 0...Int(b / 4) {
    let x = F(i * 4)
    let y = F(104 + Int(sin(x / 22) * 4) * 4)
    fill(box(x, y, 4, 80), c(0xF9C8D4))
    fill(box(x, y + 6, 4, 80), c(0xD697D1))
    let t = F(124 + Int(cos(x / 17) * 3) * 4)
    fill(box(x, t, 4, 64), c(0x775DAF))
    fill(box(x, t + 10, 4, 60), c(0x483D86))
  }
  let rocket = [
    "......k......", ".....krk.....", "....krrrk....", "...krhhrrk...", "...kwwwwsk...",
    "..kwwwwwssk..", "..kwwkkkwsk..", "..kwkbhbksk..", "..kwkbbbksk..", "..kwwkkkwsk..",
    ".krwwwwwssrk.", ".krsssssssrk.", "krrkkkkkkkrrk", "krk.krorK.krk", "kk..koyok..kk",
    ".....oyO.....", "......y......",
  ]
  let chute = [
    ".....kkkkk.....", "...kkwwrwwkk...", "..krwwrrrwwrk..", ".krwwrrrrrwwrk.", "krwwwrrrrrwwwrk",
    "krwwwrrrrrwwwrk", "kkkkkkkkkkkkkkk", ".k..k.....k..k.", "..k..k...k..k..", "...k.k...k.k...",
    "....kkkkkkk....", "....kyywyok....", "....kooWook....", "....kooooOk....", "....kkkkkkk....",
  ]
  let colors: [Character: C] = [
    "k": ink, "w": c(0xfff5df), "r": c(0xff5547), "y": gold, "o": c(0xee8836), "s": c(0xB1CAFF),
    "b": c(0x2ad8fa), "h": .white,
  ]
  each(b, duo, upload) { up, _ in
    let grid = up ? rocket : chute
    let size: F = up ? 5 : 5.6
    for (j, row) in grid.enumerated() {
      for (i, char) in row.lowercased().enumerated() {
        if let tint = colors[char] {
          fill(
            box((F(i) - F(row.count) / 2) * size, 14 + F(j) * size, size + 0.28, size + 0.28), tint)
        }
      }
    }
    at(0, 129) {
      fill(box(-52, -15, 104, 35), ink)
      fill(box(-47, -20, 94, 45), ink)
      fill(box(-48, -12, 96, 29), c(0x433173))
      fill(box(-43, -16, 86, 37), c(0x433173))
      fill(box(-43, -16, 86, 3), c(0xAB94FF))
      at(english ? -33 : -26, 2) {
        if !up { ctx.rotate(by: .pi) }
        for i in 0...2 { fill(box(-2 - F(i * 4), -11 + F(i * 4), 4 + F(i * 8), 4), gold) }
        fill(box(-3, 0, 6, 11), gold)
      }
      txt(title(up), 12, 1, mini ? 22 : 17, .white, .bold, 0.5, false, 1)
    }
  }
}
func porcelain(_ b: F, _ duo: Bool, _ upload: Bool, _ mini: Bool) {
  grad(box(0, 0, b, 164), [0xFFFEFB, 0xDDE2E8], 0.7)
  each(b, duo, upload) { up, w in
    let tint = up ? 0x2664E7 : 0x008976
    at(0, 62) {
      shadow(c(0x768AA6, 0.3), 12, 6) {
        fill(dot(0, 0, 49), c(0xF9FBFF))
      }
      grad(dot(0, 0, 49), [0xDAE0E9, 0xFFFFFF], 0.42)
      line(dot(0, 0, 49), .white, 1.2)
      grad(dot(0, 0, 43.5), [0xFFFFFF, 0xEEF2F7], 0.48)
      line(arc(0, 0, 43.5, 3.6, 5.7), .white, 1.9)
      shadow(c(tint, 0.35), 4, 2) {
        at(0, 0) {
          if !up { ctx.rotate(by: .pi) }
          let p = poly([-24, -2, 0, -26, 24, -2, 15, 7, 7, -1, 7, 24, -7, 24, -7, -1, -15, 7])
          grad(p, up ? [0x69B7FF, 0x1e4af2] : [0x45e5be, 0x009784], 0.33)
          fill(poly([0, -26, 0, 24, 7, 24, 7, -1, 15, 7, 24, -2]), c(0x001155, 0.15))
          fill(poly([0, -26, -24, -2, -15, 7, 0, -8]), c(0xFFFFFF, 0.18))
        }
      }
    }
    txt(title(up), 0, 132, mini ? 22 : 17, c(0x18243B), .semibold, 0.5, false, 1)
  }
  if duo {
    fill(box(b / 2, 29, 1, 106), c(0x141E2F, 0.10))
    fill(box(b / 2 + 1, 29, 1, 106), .white)
  }
}
func air(_ b: F, _ duo: Bool, _ upload: Bool, _ mini: Bool) {
  let red = c(0xD34532)
  let navy = c(0x173e66)
  let paper = c(0xFFF5DD)
  fill(box(0, 0, b, 164), paper)
  for k in -1...Int(b / 26) + 1 {
    let x = F(k * 26)
    fill(poly([x, 0, x + 15, 0, x - 76, 164, x - 91, 164]), k % 2 == 0 ? navy : red)
  }
  fill(box(7, 7, b - 14, 150, 18), paper)
  flecks(b, 6500, 0.09)
  if duo {
    for i in 0..<18 { fill(box(b / 2 - 0.6, 14 + F(i * 8), 1.2, 4), c(0xAA8F68, 0.55)) }
  }
  each(b, duo, upload) { up, w in
    let tint = up ? red : navy
    at(0, 62) {
      at(0, 0, mini ? 0.89 : 1) {
        let trace = curve([-64, 10, -56, 27, -35, 36, -42, 18, -48, 0, -65, 41, -17, 12])
        trace.setLineDash([4, 4], count: 2, phase: 2)
        line(trace, tint.withAlphaComponent(0.79), 1.6)
        at(42, 6) {
          rotate(0.27) {
            line(dot(0, 0, 20), tint.withAlphaComponent(0.44), 1.4)
            line(dot(0, 0, 16), tint.withAlphaComponent(0.44))
            for i in -1...1 {
              let y = F(i * 5)
              line(curve([-22, y, -6, y - 6, 5, y + 6, 23, y]), tint.withAlphaComponent(0.47), 1.2)
            }
          }
        }
        at(0, up ? 0 : -3, up ? 1 : 0.90) {
          ctx.rotate(by: up ? -0.24 : 1.30)
          shadow(c(0x492213, 0.21), 3, 3) { fill(poly([-47, -14, 45, -26, -9, 30, -17, 8]), tint) }
          fill(poly([-47, -14, 45, -26, -17, 8]), c(up ? 0xF36C4A : 0x5888B7))
          fill(poly([-17, 8, 45, -26, -9, 30]), c(up ? 0x942C22 : 0x0B2748))
          fill(poly([-8, 10, 45, -26, -9, 30]), c(up ? 0xFFB39C : 0xA9CFE9))
          fill(poly([-8, 10, 45, -26, 12, 32]), tint)
        }
      }
    }
    fill(box(-52, 105, 104, 38, 5), tint)
    line(box(-49, 108, 98, 32, 3), paper.withAlphaComponent(0.65), 0.86)
    arrow(english ? -33 : -27, 124, 0.68, up, paper)
    txt(title(up), 12, 124, mini ? 22 : 17, paper, .heavy, 0.5, false, 1)
    if !mini {
      txt(
        up ? "AIR MAIL   •   01" : "AIR MAIL   •   02", -w / 2 + 20, 21, 8.6, tint, .semibold, 0,
        true, 0.8)
    }
  }
}
func pond(_ b: F, _ duo: Bool, _ upload: Bool, _ mini: Bool) {
  grad(box(0, 0, b, 164), [0x70B8A8, 0x246E70, 0x0A3748], 0.38)
  for i in 0...60 {
    let x = noise(i + 76) * b
    let y = noise(i + 176) * 164
    fill(dot(x, y, noise(i) * 3.1), c(0xb8fff9, 0.15))
    if i % 5 == 0 { line(dot(x, y, noise(i) * 6 + 4), c(0xaff2e1, 0.27), 0.7) }
  }
  func pad(_ x: F, _ y: F, _ r: F, _ a: F, _ flower: Bool) {
    at(x, y, r / 28) {
      rotate(a) {
        let p = arc(0, 0, 28, 0.25, 6.1)
        p.addLine(to: .zero)
        p.close()
        shadow(c(0x052B30, 0.33), 4, 3) { grad(p, [0xBDD87A, 0x42986F], 0.5) }
        for j in 1...11 {
          rotate(F(j) * 0.52) { line(poly([0, 0, 23, 0]), c(0xf2f5ac, 0.3), 0.65) }
        }
        if flower {
          at(-3, -3) {
            for j in 0...8 {
              rotate(F(j) * 0.7) { grad(oval(0, -8, 4.6, 10), [0xffb1bd, 0xfff9de]) }
            }
            fill(dot(0, 0, 4.3), c(0xf7b552))
          }
        }
      }
    }
  }
  each(b, duo, upload) { up, w in
    for i in 0...3 {
      line(oval(-4, 60, F(32 + i * 13), F(19 + i * 10)), c(0xDEF9D5, 0.36 - F(i) * 0.07), 1)
    }
    at(0, 58, 0.93) {
      if !up { ctx.rotate(by: .pi) }
      let fish = curve([
        -38, 21, -22, -8, -24, -37, 5, -38, 28, -39, 49, -19, 46, -8, 42, 7, 11, 1, 1, 0, -18, 0,
        -22, 19, -38, 21,
      ])
      shadow(c(0x001924, 0.42), 7, 6) {
        fill(
          curve([
            -32, 17, -45, 9, -60, 16, -67, 24, -49, 21, -51, 33, -59, 43, -46, 42, -37, 34, -32, 17,
          ]), c(0xFFF2D8, 0.87))
        fill(oval(11, 1, 8, 15), c(0xffebcd, 0.81))
        fill(oval(15, -35, 8, 12), c(0xffebcd, 0.84))
        grad(fish, [0xFFF6D8, 0xFFFEF7, 0xF1C498], 0.23)
      }
      at {
        fish.addClip()
        let coral = up ? 0xF55A22 : 0xFF942A
        fill(dot(34, -16, 11.5), c(coral))
        fill(dot(1, -22, 15), c(coral))
        fill(dot(-13, -10, 11), c(coral))
        fill(dot(-29, 11, 7), c(coral))
        fill(dot(12, -7, 5), c(0x323330))
        fill(dot(-12, -27, 7), c(0x323330))
        fill(dot(-20, 3, 3), c(0x37383b))
        line(curve([-34, 20, -15, 2, -14, -22, 19, -19]), c(0xffedbc, 0.55), 1.3)
      }
      fill(dot(41, -17, 2.1), c(0x1D2425))
      fill(dot(34, -3, 2.1), c(0x1D2425))
      for i in 0...2 { line(dot(F(52 + i * 5), F(-6 + i * 6), F(2 + i)), c(0xeefafa, 0.72), 0.89) }
    }
    pad(-w / 2 + 8, 7, 32, 0.94, true)
    pad(-w / 2 + 42, 1, 15, 1.25, false)
    pad(w / 2 - 3, 146, 30, 3.9, true)
    pad(w / 2 - 19, 114, 17, 2.95, false)
    let ink = c(0xFFF6D6)
    fill(box(-52, 108, 104, 40, 20), c(0x062e34, 0.84))
    line(box(-52, 108, 104, 40, 20), ink.withAlphaComponent(0.6))
    arrow(english ? -33 : -26, 128, 0.67, up, ink, 3.4)
    txt(title(up), 11, 128, mini ? 22 : 17, ink, .semibold, 0.5, false, 1.6)
  }
  flecks(b, 3300, 0.075)
}
func sky(_ b: F, _ duo: Bool, _ upload: Bool, _ mini: Bool) {
  let gold = c(0xF4DB9F)
  let dim = c(0xD3AD68, 0.7)
  grad(box(0, 0, b, 164), [0x111930, 0x1C2141, 0x0F1328], 0.35)
  line(box(6, 6, b - 12, 152, 19), dim, 0.7)
  line(box(9, 9, b - 18, 146, 16), dim.withAlphaComponent(0.39), 0.55)
  for i in 1...96 {
    fill(
      dot(12 + (b - 24) * noise(i + 11), 12 + 140 * noise(i + 413), noise(i + 78) * 0.79),
      gold.withAlphaComponent(0.72))
  }
  if duo {
    fill(box(b / 2 - 0.36, 9, 0.72, 146), dim)
    fill(dot(b / 2, 82, 12), c(0x151833))
    line(dot(b / 2, 82, 12), dim)
    sparkle(b / 2, 82, 8, gold)
  }
  each(b, duo, upload) { up, w in
    at(0, 62, 0.91) {
      glow(0, 0, 70, c(up ? 0xF57C16 : 0x6193ff, 0.25))
      line(dot(0, 0, 46), dim, 0.6)
      line(arc(0, 0, 50, 3.53, 5.90), gold, 0.8)
      for i in 0...47 {
        rotate(F(i) * F.pi / 24) {
          fill(dot(51, 0, i % 6 == 0 ? 1.5 : 0.75), gold)
          if up {
            let r: F = i % 2 == 0 ? 44 : 37
            fill(poly([30, -1.35, r, 0, 30, 1.35]), gold)
          }
        }
      }
      if up {
        grad(dot(0, 0, 28), [0xfff5c1, 0xffbf5e], 0.48)
        line(dot(0, 0, 24), c(0xD8923B), 0.9)
        for i in 0...7 { rotate(F(i) * F.pi / 4) { sparkle(19, 0, 2.3, c(0x9B5619, 0.84)) } }
      } else {
        rotate(-0.48) {
          let moon = curve([
            4, -38, -48, -32, -46, 36, 1, 38, 19, 39, 34, 28, 37, 13, 9, 34, -23, -4, 4, -38,
          ])
          grad(moon, [0xFFF4CE, 0xd5b57e], 0.5)
          for i in 0...6 {
            fill(dot(F(-22 + i * 2), F(-14 + i * 6), noise(i + 5) * 2.7), c(0xa28650, 0.4))
          }
        }
        sparkle(13, -11, 13, gold)
        sparkle(1, 4, 5, gold)
        sparkle(29, -22, 4, gold)
      }
      for f: F in [-1, 1] {
        sparkle(64 * f, 7 * f, 6, gold)
        sparkle(56 * f, -29 * f, 3, gold)
      }
    }
    if !english {
      for f: F in [-1, 1] {
        fill(box(f * 50 - 8, 130, 16, 0.8), dim)
        fill(dot(f * 43, 130, 1.5), gold)
      }
    }
    arrow(english ? -33 : -25, 130, 0.67, up, gold, 3.5)
    txt(title(up), 11, 130, mini ? 22 : 17, gold, .semibold, 0.5, false, 1.8)
  }
  flecks(b, 5200, 0.07)
}
func lcd(_ b: F, _ duo: Bool, _ upload: Bool, _ mini: Bool) {
  let ink = c(0x203B29)
  let frame = c(0x1f2526)
  grad(box(0, 0, b, 164), [0x474C4F, 0x181c20], 0.6)
  line(box(2, 2, b - 4, 160, 22), c(0xC3C8CA, 0.37))
  for x in [F(15), b - 15] {
    for y in [F(15), F(149)] {
      fill(dot(x, y, 5), c(0x16191C))
      grad(dot(x, y, 3.7), [0xB7BEBC, 0x686867])
      at(x, y) { rotate(0.82) { fill(box(-3.6, -0.6, 7.2, 1.2), frame) } }
    }
  }
  if !mini {
    txt(
      duo ? "S C    /    P O C K E T" : "SC–LINK", b / 2, 13, 8.3, c(0xd4d7d4), .bold, 0.5, true,
      0.8)
  }
  let area = box(11, 24, b - 22, 114, 10)
  line(area, c(0x0B1113), 6)
  grad(area, [0x799558, 0xbfd98c, 0xb4c880], 0.16)
  at {
    area.addClip()
    for k in 0...Int(b / 3) { fill(box(F(k * 3), 24, 0.46, 114), c(0x435736, 0.26)) }
    for j in 0...39 { fill(box(11, 24 + F(j * 3), b - 22, 0.45), c(0x475A37, 0.26)) }
    if duo {
      for j in 0...16 { fill(box(b / 2 - 1, 31 + F(j * 6), 2, 3), ink.withAlphaComponent(0.55)) }
    }
    each(b, duo, upload) { up, w in
      let shade = ink.withAlphaComponent(0.19)
      at(0, 64, 0.94) {
        let grid = [
          ".......#####.......", ".....##.....##.....", "....#.........#....",
          "...#...........#...", "...#...........###.", ".##..............#.",
          "#.................#", "#.................#", "#.................#",
          ".#...............#.", "..#####.....#####..",
        ]
        for (j, row) in grid.enumerated() {
          for (i, p) in row.enumerated() where p == "#" {
            fill(box(F(i * 5) - 47.5, F(j * 5) - 28, 5.1, 5.1), ink)
          }
        }
        at(0, 11) {
          if !up { ctx.rotate(by: .pi) }
          for j in 0..<4 { fill(box(-3 - F(j * 5), F(j * 5) - 19, 6 + F(j * 10), 5.1), ink) }
          fill(box(-6, 0, 12, 20), ink)
        }
        for sign: F in [-1, 1] {
          for i in 0...4 { fill(box(sign * 54 - 1.5, F(i * 7) - 14, 3, 4), shade) }
        }
      }
      fill(box(-46, 101, 92, 29, 3), ink)
      txt(title(up), 0, 115, mini ? 21 : 17, c(0xC9E999), .bold, 0.5, false, 2)
    }
  }
  for j in -4...4 { fill(box(b / 2 + F(j) * 7 - 1.8, 145, 3.6, 11, 1.8), c(0x0D1010)) }
  fill(box(29, 148, 12, 4, 2), c(0xFFA641))
}
func jelly(_ b: F, _ duo: Bool, _ upload: Bool, _ mini: Bool) {
  grad(box(0, 0, b, 164), [0xE1F5FF, 0xDECEFF, 0xFFF1F1], 0.77)
  glow(8, 155, 190, c(0xFFC8EE))
  glow(b - 19, 155, 156, c(0x8EDFEF))
  func ball(_ x: F, _ y: F, _ r: F, _ up: Bool) {
    let orb = dot(x, y, r)
    shadow(c(up ? 0x874BE1 : 0x1F91F2, 0.36), r * 0.32, r * 0.17) {
      grad(
        orb,
        up
          ? [0xfff6e2, 0xffa9eb, 0xcf70ff, 0x874af9, 0xE4BAFF]
          : [0xfffff4, 0x7afaff, 0x39b8ff, 0x2563ef, 0x7cddff], 0.32)
    }
    at(x, y, r / 45) {
      dot(0, 0, 45).addClip()
      glow(-19, 14, 38, c(up ? 0xFF4BBA : 0x55F8F9, 0.85))
      glow(26, -26, 35, c(up ? 0xFFEFAC : 0xA9FCE0, 0.94))
      glow(13, 43, 27, c(0xffebff, 0.94))
      line(arc(0, 0, 41, 0.27, 1.85), c(0xffffff, 0.63), 1.3)
      line(arc(0, 0, 38, 3.78, 4.57), c(0xffffff, 0.76), 3.5)
      line(arc(0, 0, 43, 2.1, 3.5), c(0xffefec, 0.64), 1.3)
      fill(dot(-33, -15, 2.5), .white)
      fill(oval(29, 22, 2, 3.7), c(0xffffff, 0.88))
      line(dot(0, 0, 44), c(0xFFFFFF, 0.71), 1.4)
    }
  }
  for i in 0...15 {
    let x = noise(i + 15) * b
    let y = noise(i + 37) * 164
    let nearEdge = x < 29 || x > b - 34
    let betweenButtons = duo && abs(x - b / 2) < 30
    if nearEdge || betweenButtons {
      ball(x, y, noise(i + 17) * 12 + 3, i % 2 == 1)
    }
  }
  each(b, duo, upload) { up, w in
    ball(0, 62, 46, up)
    shadow(c(up ? 0x7C188E : 0x145CA5, 0.44), 4, 2) { arrow(0, 62, 1.4, up, .white, 6.5) }
    txt(title(up), 0, 133, mini ? 23 : 17, c(0x222650), .bold, 0.5, false, 1.4)
    sparkle(-52, 32, 9, .white)
    sparkle(50, 88, 6, .white)
  }
}
func poster(_ b: F, _ duo: Bool, _ upload: Bool, _ mini: Bool) {
  let ink = c(0x171717)
  let cream = c(0xFFF0C8)
  each(b, duo, upload) { up, w in
    let x = -w / 2
    let bg = up ? c(0xff562f) : c(0x1b47bd)
    let fg = up ? ink : cream
    let hi = up ? cream : c(0xffc634)
    let region = box(x, 0, w, 164)
    region.addClip()
    fill(region, bg)
    at(w / 2, up ? 0 : 164) {
      fill(dot(0, 0, 71), hi)
      for i in 0...5 { line(dot(0, 0, F(12 + i * 10)), bg, 3) }
    }
    at(x + 50, up ? 60 : 104, mini ? 0.89 : 1) {
      if !up { ctx.rotate(by: .pi) }
      fill(poly([-42, -2, 0, -44, 42, -2, 27, 13, 11, -3, 11, 45, -11, 45, -11, -3, -27, 13]), fg)
    }
    txt(title(up), x + 17, up ? 135 : 29, mini ? 24 : 22, fg, .black, 0, false, 0.7)
    if !mini && !english {
      txt(up ? "UP" : "DN", w / 2 - 19, up ? 135 : 29, 15, fg, .heavy, 1, true)
    }
    for j in 0...3 { fill(box(x + 15 + F(j * 6), up ? 111 : 49, 3.2, 2), fg) }
  }
  flecks(b, 5800, 0.12)
}
func clouds(_ b: F, _ duo: Bool, _ upload: Bool, _ mini: Bool) {
  let ink = c(0x493540)
  grad(box(0, 0, b, 164), [0x91CEF9, 0xC7EAFF, 0xffeed6])
  if duo {
    for (i, color) in [0xFF8583, 0xFFAB57, 0xFFE478, 0xA7DDB1, 0x9899F3].enumerated() {
      line(arc(b / 2, 90, 70 - F(i * 9), .pi, 2 * F.pi), c(color), 9.4)
    }
  }
  for i in 0...Int(b / 22) + 1 {
    fill(dot(F(i * 22), 151 + noise(i + 7) * 15, 31), c(0xfffff6, 0.89))
  }
  each(b, duo, upload) { up, w in
    let main = c(up ? 0xffb6c6 : 0xa6beff)
    at(0, 62, mini ? 0.91 : 1) {
      let p = curve([
        -31, 36, -69, 37, -74, -13, -39, -15, -39, -56, 16, -64, 28, -29, 49, -36, 59, -14, 54, -5,
        80, 14, 52, 44, 30, 34, 12, 49, -12, 46, -31, 36,
      ])
      at(0, 3) {
        fill(p, ink)
        line(p, ink, 4)
      }
      fill(p, main)
      line(p, ink, 3)
      at(0, -2, 0.97) { fill(p, c(up ? 0xfff9ee : 0xf5fbff)) }
      for sign: F in [-1, 1] {
        at(sign * 20, 4) {
          fill(oval(8 * sign, 9, 8, 5), main)
          if up {
            fill(oval(0, 0, 3.8, 6), ink)
            fill(dot(0, -2, 1.4), .white)
          } else {
            line(curve([-6, 0, -4, 6, 3, 6, 6, 0]), ink, 3.4)
          }
        }
      }
      if up {
        fill(curve([-7, 5, -6, 21, 6, 21, 7, 5, -1, 6, -2, 6, -7, 5]), ink)
        fill(oval(0, 13, 3.7, 2.5), c(0xfb7c79))
      } else {
        fill(oval(0, 11, 3.7, 4.7), ink)
      }
      at(-16, -34) {
        rotate(-0.27) { fill(oval(0, 0, 14, 5), .white) }
      }
      sparkle(50, -34, 10, c(0xffef74))
      sparkle(-55, -32, 7, .white)
    }
    at(0, 130) {
      fill(box(-54, -18, 108, 39, 19), ink)
      fill(box(-54, -20, 108, 38, 19), main)
      line(box(-54, -20, 108, 38, 19), ink, 2.7)
      arrow(english ? -33 : -25, -1, 0.65, up, ink, 5.7)
      txt(title(up), 12, -1, mini ? 22 : 17, ink, .heavy, 0.5, false, 1)
    }
  }
}

func flat(_ b: F, _ duo: Bool, _ upload: Bool, _ mini: Bool, _ style: String) {
  let dark = style == "midnight"
  let tint = style == "mist"
  let solid = style == "blue"
  let blue = c(dark ? 0x0A84FF : 0x007AFF)
  let foreground = dark || solid ? C.white : c(0x131315)
  let surface = dark ? c(0x1C1C1E) : .white
  fill(box(0, 0, b, 164), solid ? blue : surface)
  if duo {
    fill(box(b / 2 - 0.6, 24, 1.2, 116), solid ? c(0xffffff, 0.32) : c(dark ? 0x38383A : 0xE5E5EA))
  }
  each(b, duo, upload) { up, w in
    let tintColor = up ? blue : c(0x168754)
    if tint { fill(box(-w / 2, 0, w, 164), up ? c(0xE8F2FF) : c(0xE3F8EE)) }
    if dark { fill(dot(0, 62, 34), c(0x0a84ff, 0.18)) }
    let lineColor = solid ? C.white : (tint ? tintColor : blue)
    at(0, 62, dark ? 1.35 : 1.72) {
      let p = Path()
      p.move(to: P(x: -12, y: 5))
      p.addLine(to: P(x: -12, y: 9))
      p.addQuadCurve(to: P(x: -9, y: 12), controlPoint: P(x: -12, y: 12))
      p.addLine(to: P(x: 9, y: 12))
      p.addQuadCurve(to: P(x: 12, y: 9), controlPoint: P(x: 12, y: 12))
      p.addLine(to: P(x: 12, y: 5))
      line(p, lineColor, 2.1)
      arrow(0, -3, 0.61, up, lineColor, 3.5)
    }
    txt(
      title(up), 0, mini ? 121 : 118, mini ? 25 : 18, tint ? tintColor : foreground, .semibold, 0.5)
  }
}
let ids = [
  "classic", "midnight", "mist", "blue", "keys", "lake", "orbit", "cats", "vinyl", "pixel",
  "porcelain", "airmail", "koi", "solar", "pocket", "jelly", "poster", "clouds",
]
let first = [keycaps, landscape, orbit, cats]
let next = [record, pixel, porcelain, air, pond, sky, lcd, jelly, poster, clouds]
func paint(_ id: Int, _ x: F, _ y: F, _ w: F, _ type: Int, _ mini: Bool) {
  at(x, y) {
    box(0, 0, w, 164).addClip()
    if id < 4 {
      flat(w, type == 0, type == 1, mini, ids[id])
    } else if id < 8 {
      first[id - 4](w, 164, type == 0, type == 1, false)
    } else {
      next[id - 8](w, type == 0, type == 1, mini)
    }
  }
}

guard CommandLine.arguments.count == 2 else {
  fatalError("用法：render <输出目录>")
}
let output = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
let format = UIGraphicsImageRendererFormat()
format.scale = 2
format.opaque = true
let renderer = UIGraphicsImageRenderer(size: CGSize(width: 350, height: 1312), format: format)
for (id, style) in ids.enumerated() {
  try autoreleasepool {
    let data = renderer.pngData { _ in
      fill(box(0, 0, 350, 1312), .white)
      // 依次绘制常规中文、常规英文、紧凑中文和紧凑英文。每组上行双按钮，下行两个单按钮。
      for group in 0..<4 {
        english = group % 2 == 1
        let compact = group >= 2
        let y = F(group * 328)
        paint(id, 0, y, 350, 0, compact)
        paint(id, 0, y + 164, 164, 1, compact)
        paint(id, 186, y + 164, 164, 2, compact)
      }
    }
    try data.write(to: output.appendingPathComponent(style + ".png"), options: .atomic)
  }
}
