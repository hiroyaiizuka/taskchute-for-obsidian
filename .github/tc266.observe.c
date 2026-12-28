// Linux, one already seeded test file. Never open its contents or watch its parent.
#include <errno.h>
#include <poll.h>
#include <stdint.h>
#include <stdio.h>
#include <sys/inotify.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>

static long long micros(struct timespec t) {
    return (long long)t.tv_sec * 1000000 + t.tv_nsec / 1000;
}

static void record(const char *path, const char *kind, uint32_t mask) {
    struct timespec now;
    struct stat st;
    clock_gettime(CLOCK_REALTIME, &now);
    int found = lstat(path, &st) == 0;
    printf("%lld %s %u %lld %lld %lld\n", micros(now), kind, mask,
           found ? (long long)st.st_size : -1,
           found ? (long long)st.st_ino : -1,
           found ? micros(st.st_mtim) : -1);
}

int main(int argc, char **argv) {
    if (argc != 2) return 1;
    const char *path = argv[1];
    int fd = inotify_init1(IN_CLOEXEC | IN_NONBLOCK);
    if (fd < 0) return 2;
    const uint32_t mask = IN_OPEN | IN_ACCESS | IN_MODIFY | IN_ATTRIB |
        IN_CLOSE | IN_MOVE_SELF | IN_DELETE_SELF | IN_DONT_FOLLOW;
    struct pollfd fds[] = {{fd, POLLIN, 0}, {STDIN_FILENO, POLLIN, 0}};
    int wd = -1, attached = 0;
    setvbuf(stdout, NULL, _IOLBF, 0);
    for (;;) {
        if (wd < 0) {
            wd = inotify_add_watch(fd, path, mask);
            if (wd >= 0) {
                record(path, "attach", 0);
                attached = 1;
            } else if (errno != ENOENT) return 3;
        }
        int rc = poll(fds, 2, wd < 0 ? 1 : -1);
        if (rc < 0 && errno == EINTR) continue;
        if (rc < 0) return 4;
        if (fds[0].revents & POLLIN) {
            _Alignas(struct inotify_event) char buf[4096];
            ssize_t n = read(fd, buf, sizeof(buf));
            if (n <= 0) return 5;
            for (ssize_t i = 0; i < n;) {
                struct inotify_event *e = (struct inotify_event *)(buf + i);
                record(path, "notify", e->mask);
                if (e->wd == wd && (e->mask & (IN_MOVE_SELF | IN_DELETE_SELF | IN_IGNORED))) {
                    if (e->mask & IN_MOVE_SELF) inotify_rm_watch(fd, wd);
                    wd = -1;
                }
                i += sizeof(*e) + e->len;
            }
        }
        if (fds[1].revents) break;
    }
    record(path, "stop", 0);
    return attached ? 0 : 6;
}
