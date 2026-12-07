# Third-party design assets

## Frappe Framework — Espresso

Espresso CSS tokens and component styles in `src/styles/espresso/` are adapted from https://github.com/frappe/frappe at revision `e8d41dd0061a32ee781caefe5d0b0d2bb7c15362`. Bazaar is an independent product.

The MIT License

Copyright (c) 2016-2021 Frappe Technologies Pvt. Ltd. <developers@frappe.io>

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.


## Inter

Inter Variable is bundled in `public/fonts/inter/` under the SIL Open Font License 1.1. The complete notice is in `public/fonts/inter/OFL.txt`. Font source: Frappe Framework `frappe/public/css/fonts/inter/InterVariable.woff2`; upstream https://github.com/rsms/inter.

`InterDashboard.woff2` is a subset of the bundled variable font under the same license. It retains both variation axes and is generated with `pyftsubset InterVariable.woff2 --unicodes='<Inter Dashboard unicode-range in globals.css>' --layout-features+=tnum,pnum,cv11,ss01,ss02 --flavor=woff2 --output-file=InterDashboard.woff2`.

## Lucide

Lucide icons are used through the `lucide-react` package under the ISC license. The package retains its upstream copyright and license notices. https://github.com/lucide-icons/lucide
