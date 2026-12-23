# mix.sh in.mp4 out.mp4 [crf]  : voice from the render, music under it, about -15 LUFS
F="[0:a]loudnorm=I=-15:TP=-1.5:LRA=9,aresample=48000,asplit[v][k];[1:a]loudnorm=I=-29:TP=-6,aresample=48000,afade=t=in:d=1.5,afade=t=out:st=156:d=3[m];[m][k]sidechaincompress=threshold=0.03:ratio=3:attack=40:release=500[md];[v][md]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.75:level=disabled[a]"
ffmpeg -loglevel error -y -i "$1" -i music.mp3 -filter_complex "$F" -map 0:v -map "[a]" ${3:--c:v copy} -c:a aac -b:a 192k -ar 48000 -movflags +faststart "$2"
