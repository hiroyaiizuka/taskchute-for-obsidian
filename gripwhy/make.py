"""Makes home179-grip-why.yml out of home179-493-grip.yml."""
s = open(".github/workflows/home179-493-grip.yml").read()
for a, b in [
    ("name: Home179 how often the grip test of 493 fails", "name: Home179 what hides the grip under the mouse"),
    ("home179-493-grip.yml", "home179-grip-why.yml"),
    ("machine: [1, 2, 3, 4, 5, 6]", "machine: [1, 2, 3]"),
    ("bash grip493/run.sh", "bash gripwhy/run.sh"),
    ("name: grip-$", "name: grip-why-$"),
    ("TIP: a1df568ba96a2028ad4ef8ab04eec8e805c80cef", "RELEASE: a89e6024c619cf9d614046f242fb9d9e3cec4f70"),
    ("      ALL: c4c3f0dee42c311150527c5ce57fa188959888d0\n", ""),
]:
    assert s.count(a) == 1, (a, s.count(a))
    s = s.replace(a, b)
open(".github/workflows/home179-grip-why.yml", "w").write(s)
