#!/bin/bash
# srv.sh model port threads [extra]
m=$1; p=$2; t=$3; shift 3
nohup <work>/w/rt2/app/llama-server -m $m --embedding --port $p -t $t -c 2048 -b 2048 -ub 2048 -np 1 "$@" > <work>/w/srv-$p.log 2>&1 &
for i in $(seq 60); do sleep 0.5; curl -sf localhost:$p/health >/dev/null && echo "up $p" && exit; done; tail -3 <work>/w/srv-$p.log | cut -c1-300
