using System;
using System.Globalization;
using System.IO;
using System.Text.RegularExpressions;

namespace InkDesk
{
    // Accept only the single-segment ASCII dialect emitted by a1-engine.js.
    // Distances are integer micrometres, including the rounded cut and alignment.
    internal static class A1Guard
    {
        private const int MaxBytes = 16 * 1024 * 1024;
        private const int PaperWidth = 210000, PaperHeight = 297000;
        private const int MaxTravel = 250000, MaxZ = 256000, CutGap = 100;
        private static readonly Regex NamePattern = new Regex(
            @"\AP(0[1-9]|[1-9][0-9]{1,15})_(1_UPPER|2_LOWER)\.gcode\z",
            RegexOptions.CultureInvariant);

        internal static void Check(string name, string text)
        {
            Match file = NamePattern.Match(name ?? string.Empty);
            if (!file.Success || long.Parse(file.Groups[1].Value, CultureInfo.InvariantCulture) > 9007199254740991L)
                throw new InvalidDataException("请使用软件生成的单页上段或下段文件名。");
            if (string.IsNullOrEmpty(text) || text.Length > MaxBytes)
                throw new InvalidDataException("单段 G-code 不能为空或超过 16 MiB。");

            // All tokens, including the comments and LF terminators, are exact ASCII.
            // Reading directly from the string avoids allocating a string per point.
            bool lower = file.Groups[2].Value == "2_LOWER";
            var r = new Reader(text);
            r.Line("; Ink A1 A4 P" + file.Groups[1].Value + (lower ? " 02 LOWER" : " 01 UPPER"),
                   "文件头的页码或上下段与文件名不符。");
            r.Token("; Alignment from paper top-left: X0.000 Y", "纸张对位说明不符。");
            int alignment = r.Millimetres();
            r.Line(" mm", "对位距离的单位不符。");
            r.Token("; Cut from paper top: ", "缺少分界位置。");
            int cut = r.Millimetres();
            if (cut <= 0 || cut >= PaperHeight || alignment != (lower ? cut : 0))
                r.Fail("分界位置越界，或与本段对位距离不符。");
            r.Line(" mm", "分界距离的单位不符。");
            r.Line("; Align the raised pen tip with the left-edge start mark. Paper XY: right +X, down -Y.",
                   "纸张方向说明不符。");
            r.Line("; Use the established machine Z reference and calibrated writing heights.",
                   "笔高标定说明不符。");
            r.Line("G21", "应先指定毫米单位 G21。");
            r.Line("G90", "应使用绝对坐标 G90。");
            r.Line("G92 X0.000 Y297.000", "起始坐标必须为 X0.000 Y297.000，不能改动 Z 基准。");
            int up = r.Height("开始时必须先抬笔。");
            if (up <= 0 || up > MaxZ) r.FailPrevious("抬笔高度超出范围。");
            r.Line("M400", "起始抬笔后缺少 M400。");
            r.Line("; Text", "缺少笔迹起始标记。");

            int down = -1;
            while (true)
            {
                int startX, startY;
                r.Move(out startX, out startY);
                // An upper stroke may also start at (0, 297). Only M400 marks a return.
                if (r.NextIs("M400\n"))
                {
                    if (down < 0) r.FailPrevious("本段没有完整笔画。");
                    if (startX != 0 || startY != PaperHeight) r.FailPrevious("结束时必须抬笔返回本段起点。");
                    r.Line("M400", "缺少结尾 M400。");
                    if (!r.AtEnd) r.Fail("只允许一个分段，结束后不能追加内容。");
                    return;
                }
                r.CheckPoint(startX, startY, cut, lower);
                int z = r.Height("移到笔画起点后必须落笔。");
                if (z >= up) r.FailPrevious("落笔高度必须低于抬笔高度。");
                if (down >= 0 && down != z) r.FailPrevious("同一段的落笔高度必须一致。");
                down = z;

                bool moved = false;
                while (r.NextIs("G1 X"))
                {
                    int x, y;
                    r.Move(out x, out y);
                    r.CheckPoint(x, y, cut, lower);
                    if (x != startX || y != startY) moved = true;
                }
                if (!moved) r.Fail("笔画至少需要两个不同的点。");
                if (r.Height("笔画结束时必须抬笔。") != up)
                    r.FailPrevious("抬笔高度与起始值不一致。");
            }
        }

        private sealed class Reader
        {
            private readonly string text;
            private int pos;
            private int line = 1;

            internal Reader(string text) { this.text = text; }
            internal bool AtEnd { get { return pos == text.Length; } }

            internal void Fail(string reason) { throw new InvalidDataException("第 " + line + " 行，" + reason); }
            internal void FailPrevious(string reason) { throw new InvalidDataException("第 " + (line - 1) + " 行，" + reason); }

            internal bool NextIs(string value)
            {
                return text.Length - pos >= value.Length &&
                    string.CompareOrdinal(text, pos, value, 0, value.Length) == 0;
            }

            internal void Token(string value, string reason)
            {
                if (!NextIs(value)) Fail(reason);
                pos += value.Length;
            }

            internal void Line(string value, string reason)
            {
                Token(value, reason);
                if (AtEnd || text[pos] != '\n') Fail("行尾有多余内容或缺少 LF 换行。");
                pos++;
                line++;
            }

            private bool Digit { get { return !AtEnd && text[pos] >= '0' && text[pos] <= '9'; } }

            internal int Millimetres()
            {
                const string bad = "坐标和笔高应为非负数，保留三位小数。";
                if (!Digit) Fail(bad);
                int result = text[pos++] - '0';
                if (result == 0 && Digit) Fail(bad);
                for (int i = 0; i < 2 && Digit; ++i)
                    result = result * 10 + (text[pos++] - '0');
                if (AtEnd || text[pos++] != '.') Fail(bad);
                for (int i = 0; i < 3; ++i)
                {
                    if (!Digit) Fail(bad);
                    result = result * 10 + (text[pos++] - '0');
                }
                return result;
            }

            private void Feed() { Line(" F8000", "仅允许固定进给 F8000。"); }

            internal int Height(string reason)
            {
                Token("G1 Z", reason);
                int z = Millimetres();
                Feed();
                return z;
            }

            internal void Move(out int x, out int y)
            {
                Token("G1 X", "应移到笔画起点或抬笔返回本段起点。");
                x = Millimetres();
                Token(" Y", "XY 移动指令不完整。");
                y = Millimetres();
                Feed();
            }

            internal void CheckPoint(int x, int y, int cut, bool lower)
            {
                int travel = PaperHeight - y;
                if (x > PaperWidth || travel < 0 || travel > MaxTravel ||
                    (lower && travel + cut > PaperHeight))
                    FailPrevious("笔迹超出 A4 纸面或本段允许行程。");
                if (lower ? travel < CutGap : travel > cut - CutGap)
                    FailPrevious("笔迹跨越分界或离分界不足 0.1 毫米。");
            }
        }
    }
}